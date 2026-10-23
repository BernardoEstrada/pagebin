import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AccessView, GrantView, InheritedGrantView, ResourceType, Role } from '@pagebin/shared';
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { newId } from '../common/crypto.js';
import type { AuthContext, UserRow } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';
import {
  type AccessContext,
  folderLineage,
  maxRole,
  type PageRow,
  PermissionsService,
} from '../permissions/permissions.service.js';

type GrantRow = Database['t']['grants']['$inferSelect'];

@Injectable()
export class GrantsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly permissions: PermissionsService,
  ) {}

  /** Throws unless the caller owns the resource. */
  async requireManage(ctx: AccessContext, type: ResourceType, id: string): Promise<void> {
    const { db, t } = this.database;
    if (type === 'page') {
      const [page] = await db.select().from(t.pages).where(eq(t.pages.id, id)).limit(1);
      if (!page) throw new NotFoundException('Page not found.');
      await this.permissions.requirePageOwner(ctx, page);
    } else if (type === 'folder') {
      if (!ctx.folders.has(id)) throw new NotFoundException('Folder not found.');
      this.permissions.requireFolderOwner(ctx, id);
    } else {
      const [tag] = await db.select({ id: t.tags.id }).from(t.tags).where(eq(t.tags.id, id)).limit(1);
      if (!tag) throw new NotFoundException('Tag not found.');
      this.permissions.requireTagOwner(ctx, id);
    }
  }

  async list(ctx: AccessContext, type: ResourceType, id: string): Promise<GrantView[]> {
    await this.requireManage(ctx, type, id);
    return this.direct(type, id);
  }

  private async direct(type: ResourceType, id: string): Promise<GrantView[]> {
    const { db, t } = this.database;
    const rows = await db
      .select({ g: t.grants, uid: t.users.id, username: t.users.username, displayName: t.users.displayName })
      .from(t.grants)
      .leftJoin(t.users, eq(t.users.id, t.grants.userId))
      .where(and(eq(t.grants.resourceType, type), eq(t.grants.resourceId, id)));
    return rows
      .map(({ g, uid, username, displayName }) => ({
        id: g.id,
        role: g.role,
        user: uid ? { id: uid, username: username!, displayName: displayName! } : null,
        pendingEmail: g.pendingEmail,
      }))
      .sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1));
  }

  /** Direct grants plus access inherited from the page's folder chain and tags. */
  async pageAccess(ctx: AccessContext, page: PageRow): Promise<AccessView> {
    const { db, t } = this.database;
    const role = await this.permissions.pageRole(ctx, page);
    const canManage = role === 'owner';
    if (!canManage && role !== 'viewer') throw new NotFoundException('Page not found.');

    const folderIds = page.folderId ? folderLineage(ctx.folders.get(page.folderId)?.path ?? '') : [];
    const tagRows = await db
      .select({ id: t.tags.id, name: t.tags.name })
      .from(t.pageTags)
      .innerJoin(t.tags, eq(t.tags.id, t.pageTags.tagId))
      .where(eq(t.pageTags.pageId, page.id));

    const conds = [];
    if (folderIds.length) conds.push(and(eq(t.grants.resourceType, 'folder'), inArray(t.grants.resourceId, folderIds)));
    if (tagRows.length) conds.push(and(eq(t.grants.resourceType, 'tag'), inArray(t.grants.resourceId, tagRows.map((r) => r.id))));

    const inherited: InheritedGrantView[] = [];
    if (conds.length) {
      const rows = await db
        .select({ g: t.grants, uid: t.users.id, username: t.users.username, displayName: t.users.displayName })
        .from(t.grants)
        .innerJoin(t.users, eq(t.users.id, t.grants.userId))
        .where(and(isNotNull(t.grants.userId), or(...conds)));
      const tagNames = new Map(tagRows.map((r) => [r.id, r.name]));
      for (const { g, uid, username, displayName } of rows) {
        const name = g.resourceType === 'folder' ? (ctx.folders.get(g.resourceId)?.name ?? '?') : (tagNames.get(g.resourceId) ?? '?');
        inherited.push({
          role: g.role,
          user: { id: uid, username, displayName },
          via: { type: g.resourceType, id: g.resourceId, name },
        });
      }
    }
    return { direct: canManage ? await this.direct('page', page.id) : [], inherited: canManage ? inherited : [], canManage };
  }

  async create(
    ctx: AccessContext,
    auth: AuthContext,
    input: { resourceType: ResourceType; resourceId: string; role: Role; userId?: string; email?: string },
  ): Promise<GrantView> {
    await this.requireManage(ctx, input.resourceType, input.resourceId);
    const { db, t } = this.database;

    let user: UserRow | undefined;
    let pendingEmail: string | null = null;
    if (input.userId) {
      [user] = await db.select().from(t.users).where(eq(t.users.id, input.userId)).limit(1);
      if (!user) throw new NotFoundException('User not found.');
    } else {
      const email = input.email!.toLowerCase();
      [user] = await db.select().from(t.users).where(eq(t.users.email, email)).limit(1);
      if (!user) pendingEmail = email;
    }

    const target = user
      ? eq(t.grants.userId, user.id)
      : eq(t.grants.pendingEmail, pendingEmail!);
    const where = and(eq(t.grants.resourceType, input.resourceType), eq(t.grants.resourceId, input.resourceId), target);
    const [existing] = await db.select().from(t.grants).where(where).limit(1);
    let id: string;
    if (existing) {
      id = existing.id;
      await db.update(t.grants).set({ role: input.role }).where(eq(t.grants.id, existing.id));
    } else {
      id = newId();
      await db.insert(t.grants).values({
        id,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        userId: user?.id ?? null,
        pendingEmail,
        role: input.role,
        grantedBy: auth.user.id,
        createdAt: new Date(),
      });
    }
    this.permissions.invalidate(auth);
    return {
      id,
      role: input.role,
      user: user ? { id: user.id, username: user.username, displayName: user.displayName } : null,
      pendingEmail,
    };
  }

  private async getGrant(id: string): Promise<GrantRow> {
    const { db, t } = this.database;
    const [grant] = await db.select().from(t.grants).where(eq(t.grants.id, id)).limit(1);
    if (!grant) throw new NotFoundException('Access entry not found.');
    return grant;
  }

  async updateRole(ctx: AccessContext, auth: AuthContext, id: string, role: Role): Promise<void> {
    const grant = await this.getGrant(id);
    await this.requireManage(ctx, grant.resourceType, grant.resourceId);
    if (grant.role === 'owner' && role !== 'owner') await this.assertNotLastOwner(grant);
    const { db, t } = this.database;
    await db.update(t.grants).set({ role }).where(eq(t.grants.id, id));
    this.permissions.invalidate(auth);
  }

  async remove(ctx: AccessContext, auth: AuthContext, id: string): Promise<void> {
    const grant = await this.getGrant(id);
    await this.requireManage(ctx, grant.resourceType, grant.resourceId);
    if (grant.role === 'owner') await this.assertNotLastOwner(grant);
    const { db, t } = this.database;
    await db.delete(t.grants).where(eq(t.grants.id, id));
    this.permissions.invalidate(auth);
  }

  /** Every page, folder and tag keeps at least one direct owner, so nothing becomes unmanageable. */
  private async assertNotLastOwner(grant: GrantRow) {
    if (!grant.userId) return;
    const { db, t } = this.database;
    const owners = await db
      .select({ id: t.grants.id })
      .from(t.grants)
      .where(
        and(
          eq(t.grants.resourceType, grant.resourceType),
          eq(t.grants.resourceId, grant.resourceId),
          eq(t.grants.role, 'owner'),
          isNotNull(t.grants.userId),
        ),
      );
    if (owners.length <= 1) throw new BadRequestException(`Add another owner before removing the last one.`);
  }

  /** Turns pending email grants into real grants once an account with that (verified) email exists. */
  async activatePending(user: Pick<UserRow, 'id' | 'email'>): Promise<number> {
    if (!user.email) return 0;
    const { db, t } = this.database;
    const pending = await db.select().from(t.grants).where(eq(t.grants.pendingEmail, user.email.toLowerCase()));
    for (const g of pending) {
      const [existing] = await db
        .select()
        .from(t.grants)
        .where(and(eq(t.grants.resourceType, g.resourceType), eq(t.grants.resourceId, g.resourceId), eq(t.grants.userId, user.id)))
        .limit(1);
      if (existing) {
        await db.update(t.grants).set({ role: maxRole(existing.role, g.role)! }).where(eq(t.grants.id, existing.id));
        await db.delete(t.grants).where(eq(t.grants.id, g.id));
      } else {
        await db.update(t.grants).set({ userId: user.id, pendingEmail: null }).where(eq(t.grants.id, g.id));
      }
    }
    return pending.length;
  }

  /** When a user is deleted, resources left without an owner go to the admin deleting them. */
  async transferOrphans(deletedUserId: string, toUserId: string): Promise<void> {
    const { db, t } = this.database;
    const owned = await db
      .select()
      .from(t.grants)
      .where(and(eq(t.grants.userId, deletedUserId), eq(t.grants.role, 'owner')));
    for (const g of owned) {
      const others = await db
        .select({ id: t.grants.id, userId: t.grants.userId })
        .from(t.grants)
        .where(
          and(
            eq(t.grants.resourceType, g.resourceType),
            eq(t.grants.resourceId, g.resourceId),
            eq(t.grants.role, 'owner'),
            isNotNull(t.grants.userId),
          ),
        );
      if (others.some((o) => o.userId !== deletedUserId)) continue;
      await db
        .insert(t.grants)
        .values({
          id: newId(),
          resourceType: g.resourceType,
          resourceId: g.resourceId,
          userId: toUserId,
          role: 'owner',
          grantedBy: toUserId,
          createdAt: new Date(),
        })
        .onConflictDoNothing();
      await db
        .update(t.grants)
        .set({ role: 'owner' })
        .where(and(eq(t.grants.resourceType, g.resourceType), eq(t.grants.resourceId, g.resourceId), eq(t.grants.userId, toUserId)));
    }
  }
}
