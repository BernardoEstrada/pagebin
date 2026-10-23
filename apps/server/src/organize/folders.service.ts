import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { FolderNode } from '@pagebin/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { newId } from '../common/crypto.js';
import type { AuthContext } from '../common/http.js';
import { DATABASE, type Database, type Tx } from '../db/database.js';
import { type AccessContext, type FolderRow, PermissionsService } from '../permissions/permissions.service.js';

@Injectable()
export class FoldersService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly permissions: PermissionsService,
  ) {}

  async list(ctx: AccessContext): Promise<FolderNode[]> {
    const rows = await this.permissions.visibleFolders(ctx);
    return rows
      .map((f) => ({ id: f.id, name: f.name, parentId: f.parentId, role: f.role }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private get(ctx: AccessContext, id: string): FolderRow {
    const folder = ctx.folders.get(id);
    if (!folder) throw new NotFoundException('Folder not found.');
    return folder;
  }

  private assertUniqueName(ctx: AccessContext, parentId: string | null, name: string, exceptId?: string) {
    const lower = name.toLowerCase();
    for (const f of ctx.folders.values()) {
      if (f.parentId === parentId && f.id !== exceptId && f.name.toLowerCase() === lower) {
        throw new ConflictException(`A folder named "${name}" already exists there.`);
      }
    }
  }

  async create(auth: AuthContext, name: string, parentId: string | null): Promise<FolderNode> {
    const ctx = await this.permissions.context(auth);
    const parent = parentId ? this.get(ctx, parentId) : null;
    if (parent) this.permissions.requireFolderOwner(ctx, parent.id);
    this.assertUniqueName(ctx, parentId, name);
    const { db, t } = this.database;
    const id = newId();
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.insert(t.folders).values({
        id,
        name,
        parentId: parent?.id ?? null,
        path: `${parent?.path ?? '/'}${id}/`,
        createdBy: auth.user.id,
        createdAt: now,
      });
      await tx.insert(t.grants).values({
        id: newId(),
        resourceType: 'folder',
        resourceId: id,
        userId: auth.user.id,
        role: 'owner',
        grantedBy: auth.user.id,
        createdAt: now,
      });
    });
    this.permissions.invalidate(auth);
    return { id, name, parentId: parent?.id ?? null, role: 'owner' };
  }

  async update(auth: AuthContext, id: string, input: { name?: string; parentId?: string | null }): Promise<void> {
    const ctx = await this.permissions.context(auth);
    const folder = this.get(ctx, id);
    this.permissions.requireFolderOwner(ctx, id);
    const { db, t } = this.database;
    const targetParent = input.parentId === undefined ? folder.parentId : input.parentId;
    this.assertUniqueName(ctx, targetParent, input.name ?? folder.name, id);

    await db.transaction(async (tx) => {
      if (input.name) await tx.update(t.folders).set({ name: input.name }).where(eq(t.folders.id, id));
      if (input.parentId !== undefined && input.parentId !== folder.parentId) {
        const parent = input.parentId ? this.get(ctx, input.parentId) : null;
        if (parent) {
          this.permissions.requireFolderOwner(ctx, parent.id);
          if (parent.path.startsWith(folder.path)) throw new BadRequestException("A folder can't be moved inside itself.");
        }
        const newPath = `${parent?.path ?? '/'}${id}/`;
        await tx.update(t.folders).set({ parentId: parent?.id ?? null }).where(eq(t.folders.id, id));
        await this.rebasePaths(tx, ctx, folder.path, newPath);
      }
    });
    this.permissions.invalidate(auth);
  }

  /**
   * Deletes a folder. Its pages and subfolders move up to the parent (or the top level).
   * Grants on the folder are removed, so access that came only from it ends.
   */
  async remove(auth: AuthContext, id: string): Promise<void> {
    const ctx = await this.permissions.context(auth);
    const folder = this.get(ctx, id);
    this.permissions.requireFolderOwner(ctx, id);
    const { db, t } = this.database;
    const parent = folder.parentId ? (ctx.folders.get(folder.parentId) ?? null) : null;

    await db.transaction(async (tx) => {
      await tx.update(t.pages).set({ folderId: parent?.id ?? null }).where(eq(t.pages.folderId, id));
      // Children move up one level: drop this folder's segment from every descendant path.
      const children = [...ctx.folders.values()].filter((f) => f.parentId === id);
      if (children.length) {
        await tx.update(t.folders).set({ parentId: parent?.id ?? null }).where(inArray(t.folders.id, children.map((c) => c.id)));
      }
      for (const f of ctx.folders.values()) {
        if (f.id !== id && f.path.startsWith(folder.path)) {
          const path = `${parent?.path ?? '/'}${f.path.slice(folder.path.length)}`;
          await tx.update(t.folders).set({ path }).where(eq(t.folders.id, f.id));
        }
      }
      await tx.delete(t.grants).where(and(eq(t.grants.resourceType, 'folder'), eq(t.grants.resourceId, id)));
      await tx.delete(t.folders).where(eq(t.folders.id, id));
    });
    this.permissions.invalidate(auth);
  }

  private async rebasePaths(tx: Tx, ctx: AccessContext, oldPath: string, newPath: string) {
    const { t } = this.database;
    for (const f of ctx.folders.values()) {
      if (f.path.startsWith(oldPath)) {
        await tx.update(t.folders).set({ path: newPath + f.path.slice(oldPath.length) }).where(eq(t.folders.id, f.id));
      }
    }
  }
}
