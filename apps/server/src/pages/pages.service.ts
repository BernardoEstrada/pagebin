import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreatePageInput,
  FeedQuery,
  FeedResponse,
  PageDetail,
  PageSummary,
  Role,
  TagSummary,
  UpdatePageInput,
  UserSummary,
  VersionFile,
  VersionSummary,
} from '@pagebin/shared';
import { and, asc, desc, eq, inArray, like, lt, notInArray, or, type SQL, sql } from 'drizzle-orm';
import { AuthService } from '../auth/auth.service.js';
import { type AppConfig, CONFIG } from '../config/config.js';
import { newId, sha256Hex } from '../common/crypto.js';
import type { AuthContext } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';
import {
  type AccessContext,
  atLeast,
  type PageRow,
  PermissionsService,
} from '../permissions/permissions.service.js';
import { STORAGE, type StorageDriver } from '../storage/storage.js';
import { ThemesService } from '../themes/themes.service.js';
import { prepareFiles, type PreparedFiles, type RawFile } from './upload.js';

export type VersionRow = Database['t']['pageVersions']['$inferSelect'];

export interface ContentInput {
  html?: string;
  markdown?: string;
  files?: RawFile[];
}

@Injectable()
export class PagesService {
  private readonly logger = new Logger(PagesService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(STORAGE) private readonly storage: StorageDriver,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly permissions: PermissionsService,
    private readonly auth: AuthService,
    private readonly themes: ThemesService,
  ) {}

  // ---------- URLs ----------

  pageUrl(slug: string): string {
    const base = this.config.isolation === 'origin' && this.config.pagesUrl ? this.config.pagesUrl : this.config.publicUrl;
    return `${base}/${slug}/`;
  }

  versionUrl(slug: string, hash: string): string {
    return `${this.pageUrl(slug)}version/${hash}/`;
  }

  // ---------- lookups ----------

  async findBySlug(slug: string): Promise<PageRow | null> {
    const { db, t } = this.database;
    const [row] = await db.select().from(t.pages).where(eq(t.pages.slug, slug.toLowerCase())).limit(1);
    return row ?? null;
  }

  /** Loads a page the caller may see through the API (role holders, public and unlisted pages). */
  async getVisible(ctx: AccessContext, slug: string): Promise<{ page: PageRow; role: Role | null }> {
    const page = await this.findBySlug(slug);
    if (!page) throw new NotFoundException('Page not found.');
    const role = await this.permissions.pageRole(ctx, page);
    if (!role && page.visibility !== 'public' && page.visibility !== 'unlisted') {
      throw new NotFoundException('Page not found.');
    }
    return { page, role };
  }

  async getOwned(ctx: AccessContext, slug: string): Promise<PageRow> {
    const page = await this.findBySlug(slug);
    if (!page) throw new NotFoundException('Page not found.');
    await this.permissions.requirePageOwner(ctx, page);
    return page;
  }

  async findVersion(pageId: string, hash: string): Promise<VersionRow | null> {
    const { db, t } = this.database;
    const [row] = await db
      .select()
      .from(t.pageVersions)
      .where(and(eq(t.pageVersions.pageId, pageId), eq(t.pageVersions.hash, hash)))
      .limit(1);
    return row ?? null;
  }

  async findVersionById(id: string | null): Promise<VersionRow | null> {
    if (!id) return null;
    const { db, t } = this.database;
    const [row] = await db.select().from(t.pageVersions).where(eq(t.pageVersions.id, id)).limit(1);
    return row ?? null;
  }

  async findAsset(versionId: string, path: string) {
    const { db, t } = this.database;
    const [row] = await db
      .select()
      .from(t.pageAssets)
      .where(and(eq(t.pageAssets.versionId, versionId), eq(t.pageAssets.path, path)))
      .limit(1);
    return row ?? null;
  }

  // ---------- feed ----------

  async feed(ctx: AccessContext, q: FeedQuery): Promise<FeedResponse> {
    const { db, t } = this.database;
    const conds: Array<SQL | undefined> = [this.permissions.feedCondition(ctx)];

    if (q.scope === 'mine' || q.scope === 'shared') {
      if (!ctx.userId) return { pages: [], total: 0 };
      conds.push(this.permissions.scopeCondition(ctx, q.scope));
    }

    const pins = await this.pinnedIds(ctx.userId);
    if (q.scope === 'pinned') {
      const ids = [...new Set([...pins.everyone, ...pins.me])];
      if (!ids.length) return { pages: [], total: 0 };
      conds.push(inArray(t.pages.id, ids));
    }

    if (q.folderId) {
      const ids = this.permissions.descendantFolderIds(ctx, q.folderId);
      if (!ids.length) return { pages: [], total: 0 };
      conds.push(inArray(t.pages.folderId, ids));
    }
    for (const tagId of q.tagIds) {
      conds.push(inArray(t.pages.id, db.select({ id: t.pageTags.pageId }).from(t.pageTags).where(eq(t.pageTags.tagId, tagId))));
    }
    if (q.q) {
      const term = `%${q.q.toLowerCase().replace(/[%_]/g, '')}%`;
      conds.push(
        or(
          like(sql`lower(${t.pages.title})`, term),
          like(t.pages.slug, term),
          like(sql`lower(coalesce(${t.pages.description}, ''))`, term),
        ),
      );
    }

    const where = and(...conds.filter((c): c is SQL => !!c));
    const order: SQL[] = [];
    if (pins.everyone.length) order.push(sql`case when ${inArray(t.pages.id, pins.everyone)} then 0 else 1 end`);
    if (pins.me.length) order.push(sql`case when ${inArray(t.pages.id, pins.me)} then 0 else 1 end`);
    order.push(
      q.sort === 'title' ? asc(sql`lower(${t.pages.title})`) : q.sort === 'created' ? desc(t.pages.createdAt) : desc(t.pages.updatedAt),
    );

    const [rows, [count]] = await Promise.all([
      db.select().from(t.pages).where(where).orderBy(...order).limit(q.limit).offset(q.offset),
      db.select({ n: sql<number>`count(*)` }).from(t.pages).where(where),
    ]);
    return { pages: await this.summaries(ctx, rows, pins), total: Number(count?.n ?? 0) };
  }

  private async pinnedIds(userId: string | null): Promise<{ me: string[]; everyone: string[] }> {
    const { db, t } = this.database;
    const keys = userId ? ['*', userId] : ['*'];
    const rows = await db.select({ pageId: t.pins.pageId, key: t.pins.scopeKey }).from(t.pins).where(inArray(t.pins.scopeKey, keys));
    return {
      everyone: rows.filter((r) => r.key === '*').map((r) => r.pageId),
      me: rows.filter((r) => r.key !== '*').map((r) => r.pageId),
    };
  }

  // ---------- serialization ----------

  async summaries(
    ctx: AccessContext,
    rows: PageRow[],
    pins?: { me: string[]; everyone: string[] },
  ): Promise<PageSummary[]> {
    if (!rows.length) return [];
    const { db, t } = this.database;
    const ids = rows.map((r) => r.id);
    const versionIds = rows.map((r) => r.defaultVersionId).filter((v): v is string => !!v);

    const [tagRows, ownerRows, versionRows, pinRows] = await Promise.all([
      db
        .select({ pageId: t.pageTags.pageId, id: t.tags.id, name: t.tags.name, color: t.tags.color, icon: t.tags.icon })
        .from(t.pageTags)
        .innerJoin(t.tags, eq(t.tags.id, t.pageTags.tagId))
        .where(inArray(t.pageTags.pageId, ids)),
      db
        .select({ pageId: t.grants.resourceId, id: t.users.id, username: t.users.username, displayName: t.users.displayName })
        .from(t.grants)
        .innerJoin(t.users, eq(t.users.id, t.grants.userId))
        .where(and(eq(t.grants.resourceType, 'page'), eq(t.grants.role, 'owner'), inArray(t.grants.resourceId, ids))),
      versionIds.length
        ? db.select({ id: t.pageVersions.id, hash: t.pageVersions.hash }).from(t.pageVersions).where(inArray(t.pageVersions.id, versionIds))
        : Promise.resolve([]),
      pins ? Promise.resolve(null) : this.pinnedIds(ctx.userId),
    ]);
    const pinSets = pins ?? pinRows!;
    const pinnedMe = new Set(pinSets.me);
    const pinnedAll = new Set(pinSets.everyone);

    const tagsBy = groupBy(tagRows, (r) => r.pageId);
    const ownersBy = groupBy(ownerRows, (r) => r.pageId);
    const hashBy = new Map(versionRows.map((v) => [v.id, v.hash]));

    return rows.map((p) => {
      const tags: TagSummary[] = (tagsBy.get(p.id) ?? [])
        .map(({ id, name, color, icon }) => ({ id, name, color, icon }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const owners: UserSummary[] = (ownersBy.get(p.id) ?? []).map(({ id, username, displayName }) => ({ id, username, displayName }));
      return {
        id: p.id,
        slug: p.slug,
        title: p.title,
        description: p.description,
        visibility: p.visibility,
        url: this.pageUrl(p.slug),
        folderId: p.folderId,
        tags,
        owners,
        role: this.permissions.pageRoleFrom(ctx, p, tags.map((tg) => tg.id)),
        pinned: { me: pinnedMe.has(p.id), everyone: pinnedAll.has(p.id) },
        defaultVersionHash: p.defaultVersionId ? (hashBy.get(p.defaultVersionId) ?? null) : null,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      };
    });
  }

  async detail(ctx: AccessContext, page: PageRow): Promise<PageDetail> {
    const [summary] = await this.summaries(ctx, [page]);
    return {
      ...summary!,
      banner: page.banner,
      theme: page.theme,
      ogTitle: page.ogTitle,
      ogDescription: page.ogDescription,
      ogImagePath: page.ogImagePath,
      versions: await this.versions(page),
    };
  }

  async versions(page: PageRow): Promise<VersionSummary[]> {
    const { db, t } = this.database;
    const rows = await db
      .select({ v: t.pageVersions, id: t.users.id, username: t.users.username, displayName: t.users.displayName })
      .from(t.pageVersions)
      .leftJoin(t.users, eq(t.users.id, t.pageVersions.createdBy))
      .where(eq(t.pageVersions.pageId, page.id))
      .orderBy(desc(t.pageVersions.createdAt));
    return rows.map(({ v, id, username, displayName }) => this.versionSummary(page, v, id ? { id, username: username!, displayName: displayName! } : null));
  }

  versionSummary(page: PageRow, v: VersionRow, createdBy: UserSummary | null): VersionSummary {
    return {
      id: v.id,
      hash: v.hash,
      note: v.note,
      totalSize: v.totalSize,
      fileCount: v.fileCount,
      createdAt: v.createdAt.toISOString(),
      createdBy,
      isDefault: page.defaultVersionId === v.id,
      url: this.versionUrl(page.slug, v.hash),
    };
  }

  // ---------- create / update ----------

  prepare(content: ContentInput, title?: string): PreparedFiles {
    return prepareFiles(
      { ...content, title },
      { maxBytes: this.config.limits.maxPageBytes, maxFiles: this.config.limits.maxFiles },
      { sandbox: this.config.isolation === 'sandbox' },
    );
  }

  async create(auth: AuthContext, input: CreatePageInput, content: ContentInput) {
    const { db, t } = this.database;
    const ctx = await this.permissions.context(auth);
    const prepared = this.prepare(content, input.title);
    await this.assertSlugFree(input.slug);
    if (input.folderId) this.permissions.requireFolderOwner(ctx, input.folderId);
    for (const tagId of input.tagIds ?? []) this.permissions.requireTagOwner(ctx, tagId);
    this.validateTheme(input.theme);

    const now = new Date();
    const pageId = newId();
    const theme = input.theme !== undefined ? input.theme : prepared.fromMarkdown ? 'default' : null;
    const blobs = await this.storeBlobs(prepared);

    await db.transaction(async (tx) => {
      await tx.insert(t.pages).values({
        id: pageId,
        slug: input.slug,
        title: input.title,
        description: input.description || null,
        visibility: input.visibility,
        passwordHash: input.visibility === 'password' && input.password ? await this.auth.hashPassword(input.password) : null,
        folderId: input.folderId ?? null,
        banner: input.banner,
        theme,
        ogTitle: input.ogTitle ?? null,
        ogDescription: input.ogDescription ?? null,
        ogImagePath: input.ogImagePath ?? null,
        createdBy: auth.user.id,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(t.grants).values({
        id: newId(),
        resourceType: 'page',
        resourceId: pageId,
        userId: auth.user.id,
        role: 'owner',
        grantedBy: auth.user.id,
        createdAt: now,
      });
      if (input.tagIds?.length) {
        await tx.insert(t.pageTags).values(input.tagIds.map((tagId) => ({ pageId, tagId })));
      }
    });

    const { version } = await this.insertVersion(pageId, prepared, blobs, auth.user.id, input.note ?? null, true);
    this.permissions.invalidate(auth);
    const page = (await this.findBySlug(input.slug))!;
    const fresh = await this.permissions.context(auth);
    return { page: await this.detail(fresh, page), version: this.versionSummary(page, version, summaryOf(auth)), created: true, warnings: prepared.warnings };
  }

  async update(ctx: AccessContext, page: PageRow, input: UpdatePageInput): Promise<PageRow> {
    const { db, t } = this.database;
    const patch: Partial<PageRow> = { updatedAt: new Date() };
    if (input.slug && input.slug !== page.slug) {
      await this.assertSlugFree(input.slug);
      patch.slug = input.slug;
    }
    if (input.title !== undefined) patch.title = input.title;
    if (input.description !== undefined) patch.description = input.description || null;
    if (input.banner !== undefined) patch.banner = input.banner;
    if (input.theme !== undefined) {
      this.validateTheme(input.theme);
      patch.theme = input.theme;
    }
    if (input.ogTitle !== undefined) patch.ogTitle = input.ogTitle || null;
    if (input.ogDescription !== undefined) patch.ogDescription = input.ogDescription || null;
    if (input.ogImagePath !== undefined) patch.ogImagePath = input.ogImagePath || null;

    const visibility = input.visibility ?? page.visibility;
    if (visibility === 'password') {
      if (input.password) patch.passwordHash = await this.auth.hashPassword(input.password);
      else if (!page.passwordHash) throw new BadRequestException('Password pages need a password.');
    } else {
      patch.passwordHash = null;
    }
    patch.visibility = visibility;

    await db.update(t.pages).set(patch).where(eq(t.pages.id, page.id));
    void ctx;
    return { ...page, ...patch } as PageRow;
  }

  async remove(page: PageRow): Promise<void> {
    const { db, t } = this.database;
    await db.transaction(async (tx) => {
      await tx.delete(t.grants).where(and(eq(t.grants.resourceType, 'page'), eq(t.grants.resourceId, page.id)));
      await tx.delete(t.pages).where(eq(t.pages.id, page.id));
    });
    this.collectGarbage();
  }

  async addVersion(auth: AuthContext, page: PageRow, content: ContentInput, note: string | null, makeDefault: boolean) {
    const prepared = this.prepare(content, page.title);
    const blobs = await this.storeBlobs(prepared);
    const { version, created } = await this.insertVersion(page.id, prepared, blobs, auth.user.id, note, makeDefault);
    const fresh = (await this.findBySlug(page.slug))!;
    const ctx = await this.permissions.context(auth);
    return { page: await this.detail(ctx, fresh), version: this.versionSummary(fresh, version, summaryOf(auth)), created, warnings: prepared.warnings };
  }

  async setDefaultVersion(page: PageRow, hash: string): Promise<void> {
    const version = await this.findVersion(page.id, hash);
    if (!version) throw new NotFoundException('Version not found.');
    const { db, t } = this.database;
    await db.update(t.pages).set({ defaultVersionId: version.id, updatedAt: new Date() }).where(eq(t.pages.id, page.id));
  }

  async deleteVersion(page: PageRow, hash: string): Promise<void> {
    const version = await this.findVersion(page.id, hash);
    if (!version) throw new NotFoundException('Version not found.');
    if (page.defaultVersionId === version.id) {
      throw new BadRequestException('This is the default version. Choose another default first.');
    }
    const { db, t } = this.database;
    const [count] = await db.select({ n: sql<number>`count(*)` }).from(t.pageVersions).where(eq(t.pageVersions.pageId, page.id));
    if (Number(count?.n) <= 1) throw new BadRequestException('A page needs at least one version.');
    await db.delete(t.pageVersions).where(eq(t.pageVersions.id, version.id));
    this.collectGarbage();
  }

  async duplicate(auth: AuthContext, source: PageRow, slug: string, title?: string) {
    const { db, t } = this.database;
    await this.assertSlugFree(slug);
    const version = await this.findVersionById(source.defaultVersionId);
    if (!version) throw new BadRequestException('The source page has no version to copy.');
    const assets = await db.select().from(t.pageAssets).where(eq(t.pageAssets.versionId, version.id));
    const now = new Date();
    const pageId = newId();
    const versionId = newId();
    await db.transaction(async (tx) => {
      await tx.insert(t.pages).values({
        id: pageId,
        slug,
        title: title || `${source.title} (copy)`,
        description: source.description,
        visibility: source.visibility === 'password' ? 'private' : source.visibility,
        banner: source.banner,
        theme: source.theme,
        ogTitle: source.ogTitle,
        ogDescription: source.ogDescription,
        ogImagePath: source.ogImagePath,
        createdBy: auth.user.id,
        createdAt: now,
        updatedAt: now,
        defaultVersionId: versionId,
      });
      await tx.insert(t.grants).values({
        id: newId(),
        resourceType: 'page',
        resourceId: pageId,
        userId: auth.user.id,
        role: 'owner',
        grantedBy: auth.user.id,
        createdAt: now,
      });
      await tx.insert(t.pageVersions).values({
        ...version,
        id: versionId,
        pageId,
        note: `Copied from ${source.slug}@${version.hash}`,
        createdBy: auth.user.id,
        createdAt: now,
      });
      if (assets.length) {
        await tx.insert(t.pageAssets).values(assets.map((a) => ({ ...a, id: newId(), versionId })));
      }
    });
    this.permissions.invalidate(auth);
    const ctx = await this.permissions.context(auth);
    return this.detail(ctx, (await this.findBySlug(slug))!);
  }

  // ---------- folders, tags, pins ----------

  async setFolder(ctx: AccessContext, page: PageRow, folderId: string | null): Promise<void> {
    if (folderId) {
      if (!ctx.folders.has(folderId)) throw new NotFoundException('Folder not found.');
      this.permissions.requireFolderOwner(ctx, folderId);
    }
    const { db, t } = this.database;
    await db.update(t.pages).set({ folderId, updatedAt: new Date() }).where(eq(t.pages.id, page.id));
  }

  async addTag(ctx: AccessContext, page: PageRow, tagId: string): Promise<void> {
    this.permissions.requireTagOwner(ctx, tagId);
    const { db, t } = this.database;
    await db.insert(t.pageTags).values({ pageId: page.id, tagId }).onConflictDoNothing();
  }

  /** Removing a tag needs page ownership or tag ownership. */
  async removeTag(ctx: AccessContext, page: PageRow, tagId: string): Promise<void> {
    const pageRole = await this.permissions.pageRole(ctx, page);
    if (pageRole !== 'owner' && this.permissions.tagRole(ctx, tagId) !== 'owner') {
      throw new ForbiddenException('You need owner access to the page or the tag.');
    }
    const { db, t } = this.database;
    await db.delete(t.pageTags).where(and(eq(t.pageTags.pageId, page.id), eq(t.pageTags.tagId, tagId)));
  }

  /** Any signed-in user who can see the page can pin it (for themselves or everyone) and unpin it. */
  async setPin(ctx: AccessContext, auth: AuthContext, slug: string, scope: 'me' | 'everyone', pinned: boolean) {
    const page = await this.findBySlug(slug);
    if (!page) throw new NotFoundException('Page not found.');
    const role = await this.permissions.pageRole(ctx, page);
    if (!atLeast(role, 'viewer') && page.visibility !== 'public') throw new NotFoundException('Page not found.');
    const { db, t } = this.database;
    const scopeKey = scope === 'everyone' ? '*' : auth.user.id;
    if (pinned) {
      await db
        .insert(t.pins)
        .values({ id: newId(), pageId: page.id, scopeKey, pinnedBy: auth.user.id, createdAt: new Date() })
        .onConflictDoNothing();
    } else {
      await db.delete(t.pins).where(and(eq(t.pins.pageId, page.id), eq(t.pins.scopeKey, scopeKey)));
    }
  }

  // ---------- files ----------

  async versionFiles(versionId: string): Promise<VersionFile[]> {
    const { db, t } = this.database;
    const rows = await db
      .select({ path: t.pageAssets.path, size: t.pageAssets.size, contentType: t.pageAssets.contentType })
      .from(t.pageAssets)
      .where(eq(t.pageAssets.versionId, versionId))
      .orderBy(asc(t.pageAssets.path));
    return rows;
  }

  async readVersionFiles(versionId: string): Promise<RawFile[]> {
    const { db, t } = this.database;
    const rows = await db.select().from(t.pageAssets).where(eq(t.pageAssets.versionId, versionId));
    return Promise.all(rows.map(async (r) => ({ path: r.path, data: await this.storage.read(r.blobHash) })));
  }

  async resolveVersion(page: PageRow, hash?: string): Promise<VersionRow> {
    const version = hash ? await this.findVersion(page.id, hash) : await this.findVersionById(page.defaultVersionId);
    if (!version) throw new NotFoundException('Version not found.');
    return version;
  }

  // ---------- internals ----------

  async assertSlugFree(slug: string): Promise<void> {
    if (await this.findBySlug(slug)) throw new ConflictException(`The name "${slug}" is already taken.`);
  }

  async isSlugFree(slug: string): Promise<boolean> {
    return !(await this.findBySlug(slug));
  }

  private validateTheme(theme: string | null | undefined) {
    if (theme && theme !== 'default' && !this.themes.has(theme)) {
      throw new BadRequestException(`Unknown theme "${theme}".`);
    }
  }

  private async storeBlobs(prepared: PreparedFiles): Promise<string[]> {
    const { db, t } = this.database;
    const hashes: string[] = [];
    for (const f of prepared.files) {
      const hash = await this.storage.put(f.data);
      hashes.push(hash);
      await db
        .insert(t.blobs)
        .values({ hash, size: f.data.length, storageDriver: this.storage.name, createdAt: new Date() })
        // Refresh the timestamp so garbage collection's grace period protects blobs being re-used right now.
        .onConflictDoUpdate({ target: t.blobs.hash, set: { createdAt: new Date() } });
    }
    return hashes;
  }

  private async insertVersion(
    pageId: string,
    prepared: PreparedFiles,
    blobHashes: string[],
    userId: string,
    note: string | null,
    makeDefault: boolean,
  ): Promise<{ version: VersionRow; created: boolean }> {
    const { db, t } = this.database;
    const manifest = prepared.files
      .map((f, i) => `${f.path}\u0000${blobHashes[i]}`)
      .sort()
      .join('\n');
    const hash = sha256Hex(manifest).slice(0, 10);

    const existing = await this.findVersion(pageId, hash);
    if (existing) {
      if (makeDefault) {
        await db.update(t.pages).set({ defaultVersionId: existing.id, updatedAt: new Date() }).where(eq(t.pages.id, pageId));
      }
      return { version: existing, created: false };
    }

    const version: VersionRow = {
      id: newId(),
      pageId,
      hash,
      note,
      totalSize: prepared.totalSize,
      fileCount: prepared.files.length,
      createdBy: userId,
      createdAt: new Date(),
    };
    await db.transaction(async (tx) => {
      await tx.insert(t.pageVersions).values(version);
      // Insert assets in chunks to stay under SQLite's bound-parameter limit.
      const rows = prepared.files.map((f, i) => ({
        id: newId(),
        versionId: version.id,
        path: f.path,
        blobHash: blobHashes[i]!,
        contentType: f.contentType,
        size: f.data.length,
      }));
      for (let i = 0; i < rows.length; i += 100) await tx.insert(t.pageAssets).values(rows.slice(i, i + 100));
      const patch: Partial<PageRow> = { updatedAt: new Date() };
      if (makeDefault) patch.defaultVersionId = version.id;
      await tx.update(t.pages).set(patch).where(eq(t.pages.id, pageId));
    });
    return { version, created: true };
  }

  /** Deletes blobs that no version references any more. Runs in the background. */
  collectGarbage(): void {
    const run = async () => {
      const { db, t } = this.database;
      const orphans = await db
        .select({ hash: t.blobs.hash })
        .from(t.blobs)
        .where(
          and(
            // Grace period: an upload stores blobs before its version rows exist.
            lt(t.blobs.createdAt, new Date(Date.now() - 10 * 60_000)),
            notInArray(t.blobs.hash, db.selectDistinct({ h: t.pageAssets.blobHash }).from(t.pageAssets)),
          ),
        );
      for (const { hash } of orphans) {
        await db.delete(t.blobs).where(eq(t.blobs.hash, hash));
        await this.storage.delete(hash);
      }
      if (orphans.length) this.logger.log(`Removed ${orphans.length} unused file(s)`);
    };
    run().catch((err) => this.logger.error(`Blob cleanup failed: ${(err as Error).message}`));
  }
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

const summaryOf = (auth: AuthContext): UserSummary => ({
  id: auth.user.id,
  username: auth.user.username,
  displayName: auth.user.displayName,
});
