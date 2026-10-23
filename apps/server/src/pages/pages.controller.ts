import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import {
  createPageSchema,
  createVersionSchema,
  duplicatePageSchema,
  feedQuerySchema,
  fileInputSchema,
  type FeedQuery,
  setFolderSchema,
  updatePageSchema,
  type UpdatePageInput,
  validateSlug,
} from '@pagebin/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { type AppConfig, CONFIG } from '../config/config.js';
import { Auth, type AuthContext, Public, RequireScope, ZodPipe } from '../common/http.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import { STORAGE, type StorageDriver } from '../storage/storage.js';
import { readContent } from './content.js';
import { PagesService } from './pages.service.js';
import { renderMarkdown } from './upload.js';
import { createZip } from './zip.js';

const renderMarkdownSchema = z.object({ markdown: z.string().max(5_000_000), title: z.string().max(200).optional() });
const versionPatchSchema = z.object({
  baseHash: z.string().min(1),
  files: z.array(fileInputSchema).default([]),
  delete: z.array(z.string()).default([]),
  note: z.string().trim().max(500).optional(),
  makeDefault: z.boolean().default(true),
});

@Controller('pages')
export class PagesController {
  constructor(
    private readonly pages: PagesService,
    private readonly permissions: PermissionsService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(STORAGE) private readonly storage: StorageDriver,
  ) {}

  @Get()
  @Public()
  @RequireScope('pages:read')
  async feed(@Auth() auth: AuthContext | null, @Query(new ZodPipe(feedQuerySchema)) query: FeedQuery) {
    return this.pages.feed(await this.permissions.context(auth), query);
  }

  @Get('check-slug')
  @RequireScope('pages:read')
  async checkSlug(@Query('slug') slug = '') {
    const error = validateSlug(slug.toLowerCase());
    if (error) return { available: false, reason: error };
    const available = await this.pages.isSlugFree(slug);
    return { available, reason: available ? null : 'Already taken.' };
  }

  @Post()
  @RequireScope('pages:write')
  @UseInterceptors(AnyFilesInterceptor())
  async create(
    @Auth() auth: AuthContext,
    @Body() body: Record<string, unknown>,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ) {
    const { meta, content } = await readContent(body, files, this.config);
    const input = new ZodPipe(createPageSchema).transform(meta);
    return this.pages.create(auth, input, content);
  }

  /** Renders Markdown with the same template used on upload (for the editor's live preview). */
  @Post('render-markdown')
  @HttpCode(200)
  @RequireScope('pages:read')
  renderMarkdown(@Body(new ZodPipe(renderMarkdownSchema)) body: { markdown: string; title?: string }) {
    return { html: renderMarkdown(body.markdown, body.title) };
  }

  @Get(':slug')
  @Public()
  @RequireScope('pages:read')
  async get(@Auth() auth: AuthContext | null, @Param('slug') slug: string) {
    const ctx = await this.permissions.context(auth);
    const { page } = await this.pages.getVisible(ctx, slug);
    return this.pages.detail(ctx, page);
  }

  @Patch(':slug')
  @RequireScope('pages:write')
  async update(@Auth() auth: AuthContext, @Param('slug') slug: string, @Body(new ZodPipe(updatePageSchema)) input: UpdatePageInput) {
    const ctx = await this.permissions.context(auth);
    const page = await this.pages.getOwned(ctx, slug);
    const updated = await this.pages.update(ctx, page, input);
    return this.pages.detail(ctx, updated);
  }

  @Delete(':slug')
  @HttpCode(204)
  @RequireScope('pages:write')
  async remove(@Auth() auth: AuthContext, @Param('slug') slug: string) {
    const ctx = await this.permissions.context(auth);
    await this.pages.remove(await this.pages.getOwned(ctx, slug));
  }

  @Post(':slug/duplicate')
  @RequireScope('pages:write')
  async duplicate(@Auth() auth: AuthContext, @Param('slug') slug: string, @Body(new ZodPipe(duplicatePageSchema)) body: { slug: string; title?: string }) {
    const ctx = await this.permissions.context(auth);
    const { page } = await this.pages.getVisible(ctx, slug);
    return this.pages.duplicate(auth, page, body.slug, body.title);
  }

  // ---------- versions ----------

  @Get(':slug/versions')
  @Public()
  @RequireScope('pages:read')
  async versions(@Auth() auth: AuthContext | null, @Param('slug') slug: string) {
    const { page } = await this.pages.getVisible(await this.permissions.context(auth), slug);
    return this.pages.versions(page);
  }

  @Post(':slug/versions')
  @RequireScope('pages:write')
  @UseInterceptors(AnyFilesInterceptor())
  async addVersion(
    @Auth() auth: AuthContext,
    @Param('slug') slug: string,
    @Body() body: Record<string, unknown>,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ) {
    const ctx = await this.permissions.context(auth);
    const page = await this.pages.getOwned(ctx, slug);
    // Patch mode: start from an existing version and change only some files (used by the web editor).
    if (!files?.length && typeof body.baseHash === 'string') {
      const patch = new ZodPipe(versionPatchSchema).transform(body);
      const base = await this.pages.resolveVersion(page, patch.baseHash);
      const current = new Map((await this.pages.readVersionFiles(base.id)).map((f) => [f.path, f.data]));
      for (const path of patch.delete) current.delete(path);
      for (const f of patch.files) current.set(f.path, Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8'));
      const content = [...current].map(([path, data]) => ({ path, data }));
      return this.pages.addVersion(auth, page, { files: content }, patch.note ?? null, patch.makeDefault);
    }
    const { meta, content } = await readContent(body, files, this.config);
    const opts = new ZodPipe(createVersionSchema).transform(meta);
    return this.pages.addVersion(auth, page, content, opts.note ?? null, opts.makeDefault);
  }

  @Get(':slug/versions/:hash')
  @Public()
  @RequireScope('pages:read')
  async versionFiles(@Auth() auth: AuthContext | null, @Param('slug') slug: string, @Param('hash') hash: string) {
    const { page } = await this.pages.getVisible(await this.permissions.context(auth), slug);
    const version = await this.pages.resolveVersion(page, hash === 'default' ? undefined : hash);
    return { hash: version.hash, files: await this.pages.versionFiles(version.id) };
  }

  /** File contents as JSON (never served raw from the app origin, so uploaded HTML can't run here). */
  @Get(':slug/versions/:hash/file')
  @Public()
  @RequireScope('pages:read')
  async versionFile(
    @Auth() auth: AuthContext | null,
    @Param('slug') slug: string,
    @Param('hash') hash: string,
    @Query('path') path: string,
  ) {
    if (!path) throw new BadRequestException('path is required.');
    const { page } = await this.pages.getVisible(await this.permissions.context(auth), slug);
    const version = await this.pages.resolveVersion(page, hash === 'default' ? undefined : hash);
    const asset = await this.pages.findAsset(version.id, path);
    if (!asset) throw new BadRequestException('No such file in this version.');
    const data = await this.storage.read(asset.blobHash);
    const isText = /^(text\/|application\/(javascript|json|xml)|image\/svg)/.test(asset.contentType);
    return {
      path: asset.path,
      contentType: asset.contentType,
      encoding: isText ? 'utf8' : 'base64',
      content: data.toString(isText ? 'utf8' : 'base64'),
    };
  }

  @Get(':slug/versions/:hash/zip')
  @Public()
  @RequireScope('pages:read')
  async zip(@Auth() auth: AuthContext | null, @Param('slug') slug: string, @Param('hash') hash: string, @Res() res: Response) {
    const { page } = await this.pages.getVisible(await this.permissions.context(auth), slug);
    const version = await this.pages.resolveVersion(page, hash === 'default' ? undefined : hash);
    const files = await this.pages.readVersionFiles(version.id);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${page.slug}-${version.hash}.zip"`);
    createZip(files).pipe(res);
  }

  @Post(':slug/versions/:hash/default')
  @HttpCode(204)
  @RequireScope('pages:write')
  async setDefault(@Auth() auth: AuthContext, @Param('slug') slug: string, @Param('hash') hash: string) {
    const page = await this.pages.getOwned(await this.permissions.context(auth), slug);
    await this.pages.setDefaultVersion(page, hash);
  }

  @Delete(':slug/versions/:hash')
  @HttpCode(204)
  @RequireScope('pages:write')
  async deleteVersion(@Auth() auth: AuthContext, @Param('slug') slug: string, @Param('hash') hash: string) {
    const page = await this.pages.getOwned(await this.permissions.context(auth), slug);
    await this.pages.deleteVersion(page, hash);
  }

  // ---------- organization ----------

  @Put(':slug/folder')
  @HttpCode(204)
  @RequireScope('pages:write')
  async setFolder(@Auth() auth: AuthContext, @Param('slug') slug: string, @Body(new ZodPipe(setFolderSchema)) body: { folderId: string | null }) {
    const ctx = await this.permissions.context(auth);
    const page = await this.pages.getOwned(ctx, slug);
    await this.pages.setFolder(ctx, page, body.folderId);
  }

  @Put(':slug/tags/:tagId')
  @HttpCode(204)
  @RequireScope('pages:write')
  async addTag(@Auth() auth: AuthContext, @Param('slug') slug: string, @Param('tagId') tagId: string) {
    const ctx = await this.permissions.context(auth);
    const page = await this.pages.getOwned(ctx, slug);
    await this.pages.addTag(ctx, page, tagId);
  }

  @Delete(':slug/tags/:tagId')
  @HttpCode(204)
  @RequireScope('pages:write')
  async removeTag(@Auth() auth: AuthContext, @Param('slug') slug: string, @Param('tagId') tagId: string) {
    const ctx = await this.permissions.context(auth);
    const { page } = await this.pages.getVisible(ctx, slug);
    await this.pages.removeTag(ctx, page, tagId);
  }

  @Put(':slug/pin')
  @HttpCode(204)
  async pin(@Auth() auth: AuthContext, @Param('slug') slug: string, @Query('scope') scope = 'me') {
    await this.pages.setPin(await this.permissions.context(auth), auth, slug, pinScope(scope), true);
  }

  @Delete(':slug/pin')
  @HttpCode(204)
  async unpin(@Auth() auth: AuthContext, @Param('slug') slug: string, @Query('scope') scope = 'me') {
    await this.pages.setPin(await this.permissions.context(auth), auth, slug, pinScope(scope), false);
  }
}

function pinScope(scope: string): 'me' | 'everyone' {
  if (scope !== 'me' && scope !== 'everyone') throw new BadRequestException('scope must be "me" or "everyone".');
  return scope;
}
