import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createFolderSchema,
  createGrantSchema,
  createTagSchema,
  RESOURCE_TYPES,
  type ResourceType,
  type Role,
  updateFolderSchema,
  updateGrantSchema,
  updateTagSchema,
} from '@pagebin/shared';
import { z } from 'zod';
import { Auth, type AuthContext, Public, RequireScope, ZodPipe } from '../common/http.js';
import { PagesService } from '../pages/pages.service.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import { FoldersService } from './folders.service.js';
import { GrantsService } from './grants.service.js';
import { TagsService } from './tags.service.js';

@Controller('folders')
export class FoldersController {
  constructor(
    private readonly folders: FoldersService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get()
  @Public()
  @RequireScope('pages:read')
  async list(@Auth() auth: AuthContext | null) {
    return this.folders.list(await this.permissions.context(auth));
  }

  @Post()
  @RequireScope('pages:write')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createFolderSchema)) body: { name: string; parentId?: string | null }) {
    return this.folders.create(auth, body.name, body.parentId ?? null);
  }

  @Patch(':id')
  @HttpCode(204)
  @RequireScope('pages:write')
  update(@Auth() auth: AuthContext, @Param('id') id: string, @Body(new ZodPipe(updateFolderSchema)) body: { name?: string; parentId?: string | null }) {
    return this.folders.update(auth, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireScope('pages:write')
  remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.folders.remove(auth, id);
  }
}

@Controller('tags')
export class TagsController {
  constructor(
    private readonly tags: TagsService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get()
  @Public()
  @RequireScope('pages:read')
  async list(@Auth() auth: AuthContext | null) {
    return this.tags.list(await this.permissions.context(auth));
  }

  @Post()
  @RequireScope('pages:write')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createTagSchema)) body: { name: string; color?: string | null }) {
    return this.tags.create(auth, body.name, body.color ?? null);
  }

  @Patch(':id')
  @HttpCode(204)
  @RequireScope('pages:write')
  update(@Auth() auth: AuthContext, @Param('id') id: string, @Body(new ZodPipe(updateTagSchema)) body: { name?: string; color?: string | null }) {
    return this.tags.update(auth, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireScope('pages:write')
  remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.tags.remove(auth, id);
  }
}

const listGrantsQuery = z.object({ resourceType: z.enum(RESOURCE_TYPES), resourceId: z.string().min(1) });

@Controller()
export class GrantsController {
  constructor(
    private readonly grants: GrantsService,
    private readonly pages: PagesService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get('grants')
  async list(@Auth() auth: AuthContext, @Query(new ZodPipe(listGrantsQuery)) q: { resourceType: ResourceType; resourceId: string }) {
    return this.grants.list(await this.permissions.context(auth), q.resourceType, q.resourceId);
  }

  @Post('grants')
  async create(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(createGrantSchema))
    body: { resourceType: ResourceType; resourceId: string; role: Role; userId?: string; email?: string },
  ) {
    return this.grants.create(await this.permissions.context(auth), auth, body);
  }

  @Patch('grants/:id')
  @HttpCode(204)
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @Body(new ZodPipe(updateGrantSchema)) body: { role: Role }) {
    await this.grants.updateRole(await this.permissions.context(auth), auth, id, body.role);
  }

  @Delete('grants/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.grants.remove(await this.permissions.context(auth), auth, id);
  }

  @Get('pages/:slug/access')
  async pageAccess(@Auth() auth: AuthContext, @Param('slug') slug: string) {
    const ctx = await this.permissions.context(auth);
    const { page } = await this.pages.getVisible(ctx, slug);
    return this.grants.pageAccess(ctx, page);
  }
}
