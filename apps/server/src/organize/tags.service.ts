import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TagNode } from '@pagebin/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { newId } from '../common/crypto.js';
import type { AuthContext } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';
import { type AccessContext, PermissionsService } from '../permissions/permissions.service.js';

@Injectable()
export class TagsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly permissions: PermissionsService,
  ) {}

  async list(ctx: AccessContext): Promise<TagNode[]> {
    const { db, t } = this.database;
    const visible = await this.permissions.visibleTagIds(ctx);
    const rows =
      visible === 'all'
        ? await db.select().from(t.tags)
        : visible.size
          ? await db.select().from(t.tags).where(inArray(t.tags.id, [...visible.keys()]))
          : [];
    return rows
      .map((tag) => ({
        id: tag.id,
        name: tag.name,
        color: tag.color,
        icon: tag.icon,
        role: visible === 'all' ? ('owner' as const) : (visible.get(tag.id) ?? null),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(id: string) {
    const { db, t } = this.database;
    const [tag] = await db.select().from(t.tags).where(eq(t.tags.id, id)).limit(1);
    if (!tag) throw new NotFoundException('Tag not found.');
    return tag;
  }

  async create(auth: AuthContext, input: { name: string; color?: string | null; icon?: string | null }): Promise<TagNode> {
    const { name } = input;
    const color = input.color ?? null;
    const icon = input.icon ?? null;
    const { db, t } = this.database;
    const nameLower = name.toLowerCase();
    const [existing] = await db.select().from(t.tags).where(eq(t.tags.nameLower, nameLower)).limit(1);
    if (existing) throw new ConflictException(`A tag named "${existing.name}" already exists.`);
    const id = newId();
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.insert(t.tags).values({ id, name, nameLower, color, icon, createdBy: auth.user.id, createdAt: now });
      await tx.insert(t.grants).values({
        id: newId(),
        resourceType: 'tag',
        resourceId: id,
        userId: auth.user.id,
        role: 'owner',
        grantedBy: auth.user.id,
        createdAt: now,
      });
    });
    this.permissions.invalidate(auth);
    return { id, name, color, icon, role: 'owner' };
  }

  async update(auth: AuthContext, id: string, input: { name?: string; color?: string | null; icon?: string | null }): Promise<void> {
    const ctx = await this.permissions.context(auth);
    await this.get(id);
    this.permissions.requireTagOwner(ctx, id);
    const { db, t } = this.database;
    const patch: { name?: string; nameLower?: string; color?: string | null; icon?: string | null } = {};
    if (input.name) {
      const [clash] = await db.select().from(t.tags).where(eq(t.tags.nameLower, input.name.toLowerCase())).limit(1);
      if (clash && clash.id !== id) throw new ConflictException(`A tag named "${clash.name}" already exists.`);
      patch.name = input.name;
      patch.nameLower = input.name.toLowerCase();
    }
    if (input.color !== undefined) patch.color = input.color;
    if (input.icon !== undefined) patch.icon = input.icon;
    if (Object.keys(patch).length) await db.update(t.tags).set(patch).where(eq(t.tags.id, id));
  }

  async remove(auth: AuthContext, id: string): Promise<void> {
    const ctx = await this.permissions.context(auth);
    await this.get(id);
    this.permissions.requireTagOwner(ctx, id);
    const { db, t } = this.database;
    await db.transaction(async (tx) => {
      await tx.delete(t.grants).where(and(eq(t.grants.resourceType, 'tag'), eq(t.grants.resourceId, id)));
      await tx.delete(t.tags).where(eq(t.tags.id, id));
    });
    this.permissions.invalidate(auth);
  }
}
