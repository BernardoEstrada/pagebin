import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuthService } from '../auth/auth.service.js';
import { loadConfig } from '../config/config.js';
import { newId } from '../common/crypto.js';
import type { AuthContext, UserRow } from '../common/http.js';
import { type Database, openDatabase } from '../db/database.js';
import { FoldersService } from '../organize/folders.service.js';
import { GrantsService } from '../organize/grants.service.js';
import { TagsService } from '../organize/tags.service.js';
import { PagesService } from '../pages/pages.service.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import { LocalDiskDriver } from '../storage/storage.js';
import { ThemesService } from '../themes/themes.service.js';
import { TOKEN_SCOPES } from '@pagebin/shared';

/**
 * Wires the real services against a throwaway database (SQLite in a temp dir, or Postgres when
 * TEST_DATABASE_URL is set — CI runs both).
 */
export async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pagebin-test-'));
  const config = loadConfig({
    SESSION_SECRET: 'test-secret-test-secret-test-secret-12',
    DATA_DIR: dir,
    CLIENT_DIR: join(dir, 'client'),
    ...(process.env.TEST_DATABASE_URL ? { DATABASE_URL: process.env.TEST_DATABASE_URL } : {}),
  });
  const database = await openDatabase(config.database, true);
  if (database.dialect === 'postgres') await truncateAll(database);
  const storage = new LocalDiskDriver(config.storage.localPath);
  const permissions = new PermissionsService(database);
  const auth = new AuthService(database, config);
  const themes = new ThemesService(config);
  const pages = new PagesService(database, storage, config, permissions, auth, themes);
  const folders = new FoldersService(database, permissions);
  const tags = new TagsService(database, permissions);
  const grants = new GrantsService(database, permissions);

  async function user(username: string, role: 'admin' | 'member' = 'member'): Promise<AuthContext> {
    const row: UserRow = {
      id: newId(),
      username,
      email: `${username}@example.com`,
      emailVerified: true,
      displayName: username,
      passwordHash: null,
      role,
      status: 'active',
      mustChangePassword: false,
      authSource: 'local',
      createdAt: new Date(),
      lastLoginAt: null,
    };
    await database.db.insert(database.t.users).values(row);
    return { user: row, via: 'session', scopes: new Set(TOKEN_SCOPES) };
  }

  /** A fresh auth object, so the per-request permission cache starts empty (like a new request). */
  const fresh = (a: AuthContext): AuthContext => ({ ...a });

  async function page(owner: AuthContext, slug: string, opts: { visibility?: 'public' | 'unlisted' | 'private' | 'password'; folderId?: string; tagIds?: string[] } = {}) {
    const result = await pages.create(
      fresh(owner),
      {
        slug,
        title: slug,
        visibility: opts.visibility ?? 'private',
        password: opts.visibility === 'password' ? 'pw' : undefined,
        folderId: opts.folderId,
        tagIds: opts.tagIds,
        banner: 'inherit',
      },
      { html: `<html><head><title>${slug}</title></head><body>${slug}</body></html>` },
    );
    return (await pages.findBySlug(result.page.slug))!;
  }

  return { config, database, storage, permissions, auth, pages, folders, tags, grants, user, page, fresh, close: () => database.close() };
}

async function truncateAll(database: Database) {
  const pool = (database.db as unknown as { $client: { query(sql: string): Promise<unknown> } }).$client;
  await pool.query(
    'TRUNCATE users, oidc_identities, sessions, api_tokens, folders, tags, pages, page_versions, blobs, page_assets, page_tags, grants, pins, oauth_clients, oauth_codes, oauth_tokens CASCADE',
  );
}
