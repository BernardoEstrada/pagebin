import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Role } from '@pagebin/shared';
import { and, eq, inArray, isNotNull, not, or, type SQL } from 'drizzle-orm';
import type { AuthContext } from '../common/http.js';
import { DATABASE, type Database, type Schema } from '../db/database.js';

export type PageRow = Schema['pages']['$inferSelect'];
export type FolderRow = Schema['folders']['$inferSelect'];

/** Everything needed to answer "what can this user do?" for one request. */
export interface AccessContext {
  userId: string | null;
  isAdmin: boolean;
  /** Direct page grants. */
  pageRoles: Map<string, Role>;
  /** Folder grants, expanded down to every descendant folder (max role wins). */
  folderRoles: Map<string, Role>;
  tagRoles: Map<string, Role>;
  /** Every folder, keyed by id (folder trees are small; loading them all keeps ancestry checks simple). */
  folders: Map<string, FolderRow>;
}

const rank: Record<Role, number> = { viewer: 1, owner: 2 };

export function maxRole(...roles: Array<Role | null | undefined>): Role | null {
  let best: Role | null = null;
  for (const r of roles) if (r && (!best || rank[r] > rank[best])) best = r;
  return best;
}

export const atLeast = (role: Role | null, wanted: Role): boolean => !!role && rank[role] >= rank[wanted];

/** Folder ids from root to the folder itself, parsed from the materialized path "/a/b/c/". */
export const folderLineage = (path: string): string[] => path.split('/').filter(Boolean);

@Injectable()
export class PermissionsService {
  private readonly cache = new WeakMap<object, Promise<AccessContext>>();
  private static readonly ANON = {};

  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** Builds (once per request) the access context for the caller. */
  context(auth: AuthContext | null | undefined): Promise<AccessContext> {
    const key = auth ?? PermissionsService.ANON;
    if (!auth) return this.build(null);
    let ctx = this.cache.get(key);
    if (!ctx) {
      ctx = this.build(auth);
      this.cache.set(key, ctx);
    }
    return ctx;
  }

  /** Drops the cached context after a grant/folder/tag change in the same request. */
  invalidate(auth: AuthContext | null | undefined) {
    if (auth) this.cache.delete(auth);
  }

  private async build(auth: AuthContext | null): Promise<AccessContext> {
    const { db, t } = this.database;
    const folderRows = await db.select().from(t.folders);
    const folders = new Map(folderRows.map((f) => [f.id, f]));
    const ctx: AccessContext = {
      userId: auth?.user.id ?? null,
      isAdmin: auth?.user.role === 'admin',
      pageRoles: new Map(),
      folderRoles: new Map(),
      tagRoles: new Map(),
      folders,
    };
    if (!auth) return ctx;

    const grants = await db
      .select({ type: t.grants.resourceType, id: t.grants.resourceId, role: t.grants.role })
      .from(t.grants)
      .where(eq(t.grants.userId, auth.user.id));

    const folderGrants = new Map<string, Role>();
    for (const g of grants) {
      const target = g.type === 'page' ? ctx.pageRoles : g.type === 'tag' ? ctx.tagRoles : folderGrants;
      target.set(g.id, maxRole(target.get(g.id), g.role)!);
    }
    if (folderGrants.size) {
      for (const folder of folderRows) {
        let role: Role | null = null;
        for (const ancestorId of folderLineage(folder.path)) role = maxRole(role, folderGrants.get(ancestorId));
        if (role) ctx.folderRoles.set(folder.id, role);
      }
    }
    return ctx;
  }

  // ---------- roles ----------

  /** Effective role from grants (page, folder chain, tags). Admins are owners of everything. */
  pageRoleFrom(ctx: AccessContext, page: Pick<PageRow, 'id' | 'folderId'>, tagIds: string[]): Role | null {
    if (ctx.isAdmin) return 'owner';
    let role = ctx.pageRoles.get(page.id) ?? null;
    if (page.folderId) role = maxRole(role, ctx.folderRoles.get(page.folderId));
    for (const tagId of tagIds) role = maxRole(role, ctx.tagRoles.get(tagId));
    return role;
  }

  async pageRole(ctx: AccessContext, page: Pick<PageRow, 'id' | 'folderId'>): Promise<Role | null> {
    if (ctx.isAdmin) return 'owner';
    if (!ctx.userId) return null;
    const tagIds = ctx.tagRoles.size ? await this.pageTagIds(page.id) : [];
    return this.pageRoleFrom(ctx, page, tagIds);
  }

  folderRole(ctx: AccessContext, folderId: string): Role | null {
    if (ctx.isAdmin) return 'owner';
    return ctx.folderRoles.get(folderId) ?? null;
  }

  tagRole(ctx: AccessContext, tagId: string): Role | null {
    if (ctx.isAdmin) return 'owner';
    return ctx.tagRoles.get(tagId) ?? null;
  }

  async requirePageOwner(ctx: AccessContext, page: PageRow): Promise<void> {
    const role = await this.pageRole(ctx, page);
    if (role === 'owner') return;
    if (role === 'viewer' || page.visibility === 'public') throw new ForbiddenException('Only owners can do that.');
    throw new NotFoundException('Page not found.');
  }

  requireFolderOwner(ctx: AccessContext, folderId: string): void {
    if (this.folderRole(ctx, folderId) !== 'owner') throw new ForbiddenException('You need owner access to that folder.');
  }

  requireTagOwner(ctx: AccessContext, tagId: string): void {
    if (this.tagRole(ctx, tagId) !== 'owner') throw new ForbiddenException('You need owner access to that tag.');
  }

  async pageTagIds(pageId: string): Promise<string[]> {
    const { db, t } = this.database;
    const rows = await db.select({ tagId: t.pageTags.tagId }).from(t.pageTags).where(eq(t.pageTags.pageId, pageId));
    return rows.map((r) => r.tagId);
  }

  // ---------- SQL conditions for listings ----------

  /** Pages the user reaches through any grant (optionally only owner grants). Admin-agnostic. */
  grantedCondition(ctx: AccessContext, ownerOnly = false): SQL | undefined {
    const { db, t } = this.database;
    const pick = (m: Map<string, Role>) => [...m].filter(([, r]) => !ownerOnly || r === 'owner').map(([id]) => id);
    const pageIds = pick(ctx.pageRoles);
    const folderIds = pick(ctx.folderRoles);
    const tagIds = pick(ctx.tagRoles);
    const parts: SQL[] = [];
    if (pageIds.length) parts.push(inArray(t.pages.id, pageIds));
    if (folderIds.length) parts.push(inArray(t.pages.folderId, folderIds));
    if (tagIds.length) {
      parts.push(
        inArray(
          t.pages.id,
          db.select({ id: t.pageTags.pageId }).from(t.pageTags).where(inArray(t.pageTags.tagId, tagIds)),
        ),
      );
    }
    return parts.length ? or(...parts) : undefined;
  }

  /**
   * Pages that show up in the user's feed: public pages, plus anything reachable through a grant.
   * Unlisted and password pages only appear through grants. Admins see everything.
   */
  feedCondition(ctx: AccessContext): SQL | undefined {
    const { t } = this.database;
    if (ctx.isAdmin) return undefined;
    const isPublic = eq(t.pages.visibility, 'public');
    const granted = ctx.userId ? this.grantedCondition(ctx) : undefined;
    return granted ? or(isPublic, granted) : isPublic;
  }

  /** "Mine": owner through a grant. "Shared": reachable through grants but not as owner. */
  scopeCondition(ctx: AccessContext, scope: 'mine' | 'shared'): SQL {
    const { t } = this.database;
    const none = eq(t.pages.id, '__none__');
    const owned = this.grantedCondition(ctx, true);
    if (scope === 'mine') return owned ?? none;
    const any = this.grantedCondition(ctx);
    if (!any) return none;
    return owned ? and(any, not(owned))! : any;
  }

  // ---------- folder / tag visibility ----------

  /** Visible folders with the caller's role (null = visible only because it holds visible pages, or as an ancestor). */
  async visibleFolders(ctx: AccessContext): Promise<Array<FolderRow & { role: Role | null }>> {
    if (ctx.isAdmin) return [...ctx.folders.values()].map((f) => ({ ...f, role: 'owner' as Role }));
    const { db, t } = this.database;
    const visible = new Set<string>(ctx.folderRoles.keys());
    const where = and(isNotNull(t.pages.folderId), this.feedCondition(ctx));
    const rows = await db.selectDistinct({ folderId: t.pages.folderId }).from(t.pages).where(where);
    for (const r of rows) if (r.folderId) visible.add(r.folderId);
    // Ancestors appear too, so the tree can be navigated down to visible folders.
    for (const id of [...visible]) {
      const f = ctx.folders.get(id);
      if (f) for (const a of folderLineage(f.path)) visible.add(a);
    }
    return [...visible]
      .map((id) => ctx.folders.get(id))
      .filter((f): f is FolderRow => !!f)
      .map((f) => ({ ...f, role: ctx.folderRoles.get(f.id) ?? null }));
  }

  async visibleTagIds(ctx: AccessContext): Promise<Map<string, Role | null> | 'all'> {
    if (ctx.isAdmin) return 'all';
    const { db, t } = this.database;
    const out = new Map<string, Role | null>(ctx.tagRoles);
    const rows = await db
      .selectDistinct({ tagId: t.pageTags.tagId })
      .from(t.pageTags)
      .innerJoin(t.pages, eq(t.pages.id, t.pageTags.pageId))
      .where(this.feedCondition(ctx));
    for (const r of rows) if (!out.has(r.tagId)) out.set(r.tagId, null);
    return out;
  }

  /** The folder plus all its descendants. */
  descendantFolderIds(ctx: AccessContext, folderId: string): string[] {
    const root = ctx.folders.get(folderId);
    if (!root) return [];
    return [...ctx.folders.values()].filter((f) => f.path.startsWith(root.path)).map((f) => f.id);
  }
}
