import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createPageSchema, type TokenScope, VISIBILITIES } from '@pagebin/shared';
import { z } from 'zod';
import type { AuthContext } from '../common/http.js';
import { ZodPipe } from '../common/http.js';
import { FoldersService } from '../organize/folders.service.js';
import { TagsService } from '../organize/tags.service.js';
import { type ContentInput, PagesService } from '../pages/pages.service.js';
import { type AccessContext, PermissionsService } from '../permissions/permissions.service.js';
import { STORAGE_NOTE } from './notes.js';
import { ThemesService } from '../themes/themes.service.js';
import { APP_VERSION } from '../version.js';

const fileSchema = z.object({
  path: z.string().describe('Relative path inside the page, e.g. "index.html" or "img/logo.png".'),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});

const contentShape = {
  html: z.string().optional().describe('A complete HTML document. Becomes index.html.'),
  markdown: z.string().optional().describe('Markdown, rendered to a themed HTML page.'),
  files: z.array(fileSchema).optional().describe('Multiple files. Must include index.html at the top level.'),
};

const metaShape = {
  title: z.string().optional(),
  description: z.string().optional(),
  folder: z.string().optional().describe('Folder id or path like "Reports/2026". You must own the folder.'),
  tags: z.array(z.string()).optional().describe('Tag names. Missing tags are created (you become their owner).'),
  theme: z.string().nullable().optional().describe('Theme family from list_themes, "default", or null for none.'),
  ogTitle: z.string().optional().describe('Link-preview title.'),
  ogDescription: z.string().optional().describe('Link-preview description.'),
};

const ok = (data: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

function errorMessage(err: unknown): string {
  if (err instanceof HttpException) {
    const r = err.getResponse();
    return typeof r === 'string' ? r : ((r as { message?: string }).message ?? err.message);
  }
  return err instanceof Error ? err.message : String(err);
}

/** Builds a per-request MCP server whose tools act as the authenticated user. */
@Injectable()
export class McpTools {
  constructor(
    private readonly pages: PagesService,
    private readonly permissions: PermissionsService,
    private readonly folders: FoldersService,
    private readonly tags: TagsService,
    private readonly themes: ThemesService,
  ) {}

  createServer(auth: AuthContext): McpServer {
    const server = new McpServer(
      { name: 'pagebin', version: APP_VERSION },
      {
        instructions:
          'Publish static HTML pages and get shareable URLs. Prefer one self-contained index.html with relative paths. ' +
          'Default visibility is private; only make pages public when the user asks. Always give the user the returned URL. ' +
          STORAGE_NOTE,
      },
    );

    const guard =
      <A>(scope: TokenScope, fn: (args: A, ctx: AccessContext) => Promise<unknown>) =>
      async (args: A): Promise<CallToolResult> => {
        if (!auth.scopes.has(scope)) return fail(`This token lacks the "${scope}" scope.`);
        try {
          this.permissions.invalidate(auth);
          return ok(await fn(args, await this.permissions.context(auth)));
        } catch (err) {
          return fail(errorMessage(err));
        }
      };

    server.registerTool(
      'create_page',
      {
        title: 'Create page',
        description: 'Publish a new page under /<slug>/. Returns its URL and any warnings about the content.',
        inputSchema: {
          slug: z.string().describe('URL name: lowercase letters, digits and dashes.'),
          ...contentShape,
          ...metaShape,
          title: z.string().describe('Page title shown in the feed.'),
          visibility: z.enum(VISIBILITIES).default('private'),
          password: z.string().optional().describe('Required when visibility is "password".'),
          note: z.string().optional(),
        },
        annotations: { destructiveHint: false, idempotentHint: false },
      },
      guard('pages:write', async (args, ctx) => {
        const folderId = args.folder ? this.resolveFolder(ctx, args.folder) : undefined;
        const tagIds = args.tags?.length ? await this.resolveTags(auth, args.tags) : undefined;
        const input = new ZodPipe(createPageSchema).transform({
          slug: args.slug,
          title: args.title,
          description: args.description,
          visibility: args.visibility,
          password: args.password,
          folderId,
          tagIds,
          theme: args.theme,
          ogTitle: args.ogTitle,
          ogDescription: args.ogDescription,
          note: args.note,
        });
        const result = await this.pages.create(auth, input, toContent(args));
        return { url: result.page.url, slug: result.page.slug, versionHash: result.version.hash, visibility: result.page.visibility, warnings: result.warnings };
      }),
    );

    server.registerTool(
      'update_page',
      {
        title: 'Update page',
        description: 'Upload a new version of a page you own (and/or change its metadata). New versions become the default unless makeDefault is false.',
        inputSchema: {
          slug: z.string(),
          ...contentShape,
          ...metaShape,
          note: z.string().optional().describe('Short description of the change.'),
          makeDefault: z.boolean().default(true),
        },
      },
      guard('pages:write', async (args, ctx) => {
        let page = await this.pages.getOwned(ctx, args.slug);
        if (args.title || args.description !== undefined || args.theme !== undefined || args.ogTitle || args.ogDescription) {
          page = await this.pages.update(ctx, page, {
            title: args.title,
            description: args.description,
            theme: args.theme,
            ogTitle: args.ogTitle,
            ogDescription: args.ogDescription,
          });
        }
        if (args.folder) await this.pages.setFolder(ctx, page, this.resolveFolder(ctx, args.folder));
        for (const tagId of args.tags?.length ? await this.resolveTags(auth, args.tags) : []) {
          this.permissions.invalidate(auth);
          await this.pages.addTag(await this.permissions.context(auth), page, tagId);
        }
        const content = toContent(args);
        if (content.html === undefined && content.markdown === undefined && !content.files) {
          return { url: this.pages.pageUrl(page.slug), updated: 'metadata only' };
        }
        const result = await this.pages.addVersion(auth, page, content, args.note ?? null, args.makeDefault);
        return {
          url: result.page.url,
          versionUrl: result.version.url,
          versionHash: result.version.hash,
          newVersion: result.created,
          isDefault: result.version.isDefault || args.makeDefault,
          warnings: result.warnings,
        };
      }),
    );

    server.registerTool(
      'list_pages',
      {
        title: 'List pages',
        description: 'List pages you can see, newest first.',
        inputSchema: {
          query: z.string().optional(),
          folder: z.string().optional().describe('Folder id or path.'),
          tag: z.string().optional().describe('Tag name.'),
          scope: z.enum(['all', 'mine', 'shared', 'pinned']).default('all'),
          limit: z.number().int().min(1).max(200).default(50),
        },
        annotations: { readOnlyHint: true },
      },
      guard('pages:read', async (args, ctx) => {
        const tagId = args.tag ? (await this.tags.list(ctx)).find((tg) => tg.name.toLowerCase() === args.tag!.toLowerCase())?.id : undefined;
        if (args.tag && !tagId) return { pages: [], total: 0 };
        const feed = await this.pages.feed(ctx, {
          scope: args.scope,
          q: args.query,
          folderId: args.folder ? this.resolveFolder(ctx, args.folder) : undefined,
          tagIds: tagId ? [tagId] : [],
          sort: 'updated',
          limit: args.limit,
          offset: 0,
        });
        return {
          total: feed.total,
          pages: feed.pages.map((p) => ({
            slug: p.slug,
            title: p.title,
            visibility: p.visibility,
            url: p.url,
            role: p.role,
            tags: p.tags.map((tg) => tg.name),
            updatedAt: p.updatedAt,
          })),
        };
      }),
    );

    server.registerTool(
      'get_page',
      {
        title: 'Get page',
        description: 'Page metadata, versions and files. Includes index.html content by default.',
        inputSchema: {
          slug: z.string(),
          versionHash: z.string().optional(),
          includeContent: z.boolean().default(true).describe('Include the text of index.html (and other text files up to 200 KB total).'),
        },
        annotations: { readOnlyHint: true },
      },
      guard('pages:read', async (args, ctx) => {
        const { page } = await this.pages.getVisible(ctx, args.slug);
        const detail = await this.pages.detail(ctx, page);
        const version = await this.pages.resolveVersion(page, args.versionHash);
        const files = await this.pages.versionFiles(version.id);
        let content: Record<string, string> | undefined;
        if (args.includeContent) {
          content = {};
          let budget = 200 * 1024;
          const all = await this.pages.readVersionFiles(version.id);
          const ordered = [...all].sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : 0));
          for (const f of ordered) {
            if (!/\.(html?|css|m?js|json|svg|md|txt)$/i.test(f.path) || f.data.length > budget) continue;
            content[f.path] = f.data.toString('utf8');
            budget -= f.data.length;
          }
        }
        return {
          slug: detail.slug,
          title: detail.title,
          description: detail.description,
          visibility: detail.visibility,
          url: detail.url,
          role: detail.role,
          theme: detail.theme,
          tags: detail.tags.map((tg) => tg.name),
          version: { hash: version.hash, isDefault: version.id === page.defaultVersionId },
          versions: detail.versions.map((v) => ({ hash: v.hash, note: v.note, createdAt: v.createdAt, isDefault: v.isDefault })),
          files,
          content,
        };
      }),
    );

    server.registerTool(
      'delete_page',
      {
        title: 'Delete page',
        description: 'Permanently delete a page you own, including all versions.',
        inputSchema: { slug: z.string() },
        annotations: { destructiveHint: true },
      },
      guard('pages:write', async (args, ctx) => {
        await this.pages.remove(await this.pages.getOwned(ctx, args.slug));
        return { deleted: args.slug };
      }),
    );

    server.registerTool(
      'set_visibility',
      {
        title: 'Set visibility',
        description: 'public: anyone, listed in the public feed. unlisted: anyone with the link. private: only people given access. password: anyone with the link and password.',
        inputSchema: { slug: z.string(), visibility: z.enum(VISIBILITIES), password: z.string().optional() },
      },
      guard('pages:write', async (args, ctx) => {
        const page = await this.pages.getOwned(ctx, args.slug);
        const updated = await this.pages.update(ctx, page, { visibility: args.visibility, password: args.password });
        return { slug: updated.slug, visibility: updated.visibility, url: this.pages.pageUrl(updated.slug) };
      }),
    );

    server.registerTool(
      'list_themes',
      {
        title: 'List themes',
        description:
          'Design-system themes a page can use. Either pass `theme` to create_page/update_page (Pagebin injects it), ' +
          'or add the returned snippet to the page <head> yourself. Themed pages can use DaisyUI classes (btn, card, badge, …) and CSS variables like var(--color-primary).',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      guard('pages:read', async () => ({
        families: this.themes.families,
        default: this.themes.resolve('default'),
        snippet: this.themes.usageSnippet('<family-id>'),
      })),
    );

    return server;
  }

  /** Accepts a folder id or a "Parent/Child" path. */
  private resolveFolder(ctx: AccessContext, ref: string): string {
    if (ctx.folders.has(ref)) return ref;
    let parentId: string | null = null;
    for (const name of ref.split('/').map((s) => s.trim()).filter(Boolean)) {
      const match = [...ctx.folders.values()].find((f) => f.parentId === parentId && f.name.toLowerCase() === name.toLowerCase());
      if (!match) throw new NotFoundException(`Folder "${ref}" not found.`);
      parentId = match.id;
    }
    if (!parentId) throw new NotFoundException(`Folder "${ref}" not found.`);
    return parentId;
  }

  private async resolveTags(auth: AuthContext, names: string[]): Promise<string[]> {
    const ctx = await this.permissions.context(auth);
    const existing = await this.tags.list(ctx);
    const ids: string[] = [];
    for (const name of names) {
      const hit = existing.find((tg) => tg.name.toLowerCase() === name.toLowerCase());
      if (hit) ids.push(hit.id);
      else ids.push((await this.tags.create(auth, name, null)).id);
    }
    this.permissions.invalidate(auth);
    return ids;
  }
}

function toContent(args: { html?: string; markdown?: string; files?: Array<{ path: string; content: string; encoding: 'utf8' | 'base64' }> }): ContentInput {
  if (args.files) return { files: args.files.map((f) => ({ path: f.path, data: Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8') })) };
  if (args.markdown !== undefined) return { markdown: args.markdown };
  return { html: args.html };
}
