import { createReadStream, existsSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { isReservedSlug } from '@pagebin/shared';
import type { NextFunction, Request, Response } from 'express';
import mime from 'mime-types';
import { AuthService } from '../auth/auth.service.js';
import { RateLimiter } from '../auth/rate-limiter.js';
import { type AppConfig, CONFIG } from '../config/config.js';
import { sha256Hex, Signer } from '../common/crypto.js';
import { PagesService, type VersionRow } from '../pages/pages.service.js';
import { type PageRow, PermissionsService } from '../permissions/permissions.service.js';
import { STORAGE, type StorageDriver } from '../storage/storage.js';
import { ThemesService } from '../themes/themes.service.js';
import {
  bannerScript,
  CLEAN_GRANT_SCRIPT,
  injectHtml,
  noticePage,
  ogTags,
  passwordPage,
  themeTags,
} from './html.js';

export const UNLOCK_TTL_MS = 7 * 86_400_000;
const GRANT_TTL_MS = 60_000;
const SANDBOX_CSP =
  'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
const PREVIEW_DOC = `<!doctype html><meta charset="utf-8"><script>addEventListener('message',function(e){var d=e.data;if(!d||d.type!=='pagebin-preview'||typeof d.html!=='string')return;document.open();document.write(d.html);document.close();},{once:true});</script>`;
const SHELL_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

interface Target {
  page: PageRow;
  slugSegment: string;
  hash?: string;
  key?: string;
  /** Path inside the version (after version/<hash>/ and ~t/<key>/). */
  inner: string;
  /** URL prefix for this page/version, e.g. "/q3/version/abc123/". */
  prefix: string;
}

/**
 * Serves uploaded pages at /<slug>/… (registered as Express middleware ahead of Nest's router).
 * Everything that isn't a page — /api, /mcp, /_app, SPA routes — falls through to next().
 */
@Injectable()
export class ServingService {
  private readonly logger = new Logger(ServingService.name);
  private readonly unlockLimiter = new RateLimiter(10, 60_000);
  private readonly pagesHost: string | null;
  private readonly spaIndex: string;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(STORAGE) private readonly storage: StorageDriver,
    private readonly pages: PagesService,
    private readonly permissions: PermissionsService,
    private readonly signer: Signer,
    private readonly auth: AuthService,
    private readonly themes: ThemesService,
  ) {
    this.pagesHost = config.isolation === 'origin' && config.pagesUrl ? new URL(config.pagesUrl).host : null;
    this.spaIndex = join(config.clientDir, 'index.html');
  }

  /** Express middleware entry point. */
  middleware = (req: Request, res: Response, next: NextFunction): void => {
    this.handle(req, res, next).catch((err: unknown) => {
      if (err instanceof HttpException) {
        if (!res.headersSent) res.status(err.getStatus()).type('text/plain').send(err.message);
        return;
      }
      this.logger.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
      if (!res.headersSent) res.status(500).type('text/plain').send('Internal error');
    });
  };

  private requestHost(req: Request): string | undefined {
    return (this.config.trustProxy ? req.get('x-forwarded-host')?.split(',')[0]?.trim() : undefined) ?? req.get('host');
  }

  private async handle(req: Request, res: Response, next: NextFunction): Promise<void> {
    const onPagesHost = !!this.pagesHost && this.requestHost(req) === this.pagesHost;
    const method = req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      if (onPagesHost) res.status(405).end();
      else next();
      return;
    }

    let path: string;
    try {
      path = decodeURIComponent(req.path);
    } catch {
      res.status(400).type('text/plain').send('Bad URL');
      return;
    }
    const segments = path.split('/');
    const first = segments[1] ?? '';

    if (first === '_preview' && segments.length === 2 && method === 'GET') return this.servePreview(res);

    if (onPagesHost) {
      if (first === '_theme') return this.serveTheme(segments.slice(2).join('/'), res);
      if (!first) {
        res.redirect(302, this.config.publicUrl);
        return;
      }
    } else if (!first || isReservedSlug(first) || first.startsWith('_') || first.startsWith('.')) {
      next();
      return;
    }

    const slugSegment = first;
    const page = await this.pages.findBySlug(slugSegment);
    if (!page || page.slug !== slugSegment.toLowerCase()) {
      if (method === 'POST') return next();
      return this.notFound(res, onPagesHost);
    }

    if (!onPagesHost && this.pagesHost) {
      res.redirect(302, `${this.config.pagesUrl}${req.originalUrl}`);
      return;
    }

    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    if (segments.length === 2) {
      // /slug → /slug/ so relative asset paths resolve inside the page.
      res.redirect(301, `/${slugSegment}/${query}`);
      return;
    }

    const target = this.parseTarget(page, slugSegment, segments.slice(2));
    if (target === 'add-slash') {
      res.redirect(301, `${req.path}/${query}`);
      return;
    }

    if (method === 'POST') {
      if (target.inner === '~unlock' && !target.key) return this.unlock(req, res, target);
      return next();
    }

    const version = target.hash
      ? await this.pages.findVersion(page.id, target.hash)
      : await this.pages.findVersionById(page.defaultVersionId);
    if (!version) return this.notFound(res, onPagesHost, 'Version not found');

    return this.serve(req, res, target, version, onPagesHost);
  }

  private parseTarget(page: PageRow, slugSegment: string, rest: string[]): Target | 'add-slash' {
    let parts = rest;
    let prefix = `/${page.slug}/`;
    let hash: string | undefined;
    let key: string | undefined;
    if (parts[0] === 'version' && parts[1]) {
      if (parts.length === 2) return 'add-slash';
      hash = parts[1];
      prefix += `version/${hash}/`;
      parts = parts.slice(2);
    }
    if (parts[0] === '~t' && parts[1]) {
      if (parts.length === 2) return 'add-slash';
      key = parts[1];
      parts = parts.slice(2);
    }
    return { page, slugSegment, hash, key, inner: parts.join('/'), prefix };
  }

  // ---------- access ----------

  private unlockCookieName(page: PageRow) {
    return `pagebin_unlock_${page.id.replace(/-/g, '').slice(-12)}`;
  }

  private passwordFingerprint(page: PageRow): string {
    return sha256Hex(page.passwordHash ?? '').slice(0, 16);
  }

  private isUnlocked(req: Request, page: PageRow): boolean {
    if (page.visibility !== 'password' || !page.passwordHash) return false;
    const data = this.signer.verify<{ pg: string; f: string }>('unlock', req.cookies?.[this.unlockCookieName(page)]);
    return !!data && data.pg === page.id && data.f === this.passwordFingerprint(page);
  }

  private assetKey(page: PageRow, version: VersionRow): string {
    return this.signer.sign('asset', { pg: page.id, v: version.id }, this.config.assetKeyTtlMs);
  }

  private validKey(key: string | undefined, page: PageRow, version: VersionRow): boolean {
    const data = this.signer.verify<{ pg: string; v: string }>('asset', key);
    return !!data && data.pg === page.id && data.v === version.id;
  }

  private async serve(req: Request, res: Response, target: Target, version: VersionRow, onPagesHost: boolean) {
    const { page } = target;
    const needsKey = page.visibility === 'private' || page.visibility === 'password';
    const isDocument = req.get('sec-fetch-dest') ? ['document', 'iframe', 'frame'].includes(req.get('sec-fetch-dest')!) : true;
    let authorized = !needsKey;
    let viaKey = false;
    let viaGrant = false;

    if (!authorized && this.validKey(target.key, page, version)) {
      authorized = true;
      viaKey = true;
    }
    if (!authorized && !onPagesHost) {
      const role = await this.permissions.pageRole(await this.permissions.context(req.identity), page);
      authorized = !!role || this.isUnlocked(req, page);
    }
    if (!authorized && onPagesHost) {
      authorized = this.isUnlocked(req, page);
      const grantParam = typeof req.query.__pb_grant === 'string' ? req.query.__pb_grant : undefined;
      if (!authorized && grantParam && grantParam !== 'denied') {
        const g = this.signer.verify<{ pg: string }>('grant', grantParam);
        if (g?.pg === page.id) authorized = viaGrant = true;
      }
      if (!authorized && isDocument && !grantParam) {
        // Ask the app host (which has the session) whether this viewer has access.
        const back = `${this.config.pagesUrl}${req.originalUrl}`;
        res.redirect(302, `${this.config.publicUrl}/api/pages/${page.slug}/grant?return=${encodeURIComponent(back)}`);
        return;
      }
    }

    if (!authorized) return this.deny(req, res, target, isDocument, onPagesHost);
    if (target.key && !viaKey) {
      // A stale or foreign key on an otherwise authorized request: send them to the clean URL.
      res.redirect(302, `${target.prefix}${target.inner}`);
      return;
    }

    const innerPath = target.inner === '' || target.inner.endsWith('/') ? `${target.inner}index.html` : target.inner;
    const asset = await this.pages.findAsset(version.id, innerPath);
    if (!asset && !/\.[a-z0-9]+$/i.test(innerPath)) {
      const dirIndex = await this.pages.findAsset(version.id, `${innerPath}/index.html`);
      if (dirIndex) {
        res.redirect(301, `${req.path}/`);
        return;
      }
    }
    if (!asset) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    const isHtml = asset.contentType.startsWith('text/html');
    const immutable = !!target.hash || viaKey;
    const visibilityScope = page.visibility === 'public' ? 'public' : 'private';

    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Robots-Tag', page.visibility === 'public' ? 'all' : 'noindex');
    if (this.config.isolation === 'sandbox') {
      res.setHeader('Content-Security-Policy', SANDBOX_CSP);
      // Sandboxed documents have an opaque origin: their fetch()/module requests are CORS requests.
      if (!needsKey || viaKey) res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
      // Only the app may frame pages (feed thumbnails); pages can't frame each other.
      res.setHeader('Content-Security-Policy', `frame-ancestors ${this.config.publicOrigin}`);
    }

    if (isHtml) {
      res.setHeader('Cache-Control', needsKey ? 'private, no-store' : `${visibilityScope}, no-cache`);
      const html = (await this.storage.read(asset.blobHash)).toString('utf8');
      const key = needsKey && !viaKey ? this.assetKey(page, version) : undefined;
      const body = this.transformHtml(html, page, target, key, viaGrant);
      res.status(200);
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', Buffer.byteLength(body));
        res.end();
      } else res.send(body);
      return;
    }

    const etag = `"${asset.blobHash.slice(0, 32)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', immutable ? `${visibilityScope}, max-age=31536000, immutable` : `${visibilityScope}, no-cache`);
    if (req.get('if-none-match') === etag) {
      res.status(304).end();
      return;
    }

    const range = parseRange(req.get('range'), asset.size);
    if (range === 'invalid') {
      res.status(416).setHeader('Content-Range', `bytes */${asset.size}`).end();
      return;
    }
    if (range) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${asset.size}`);
      res.setHeader('Content-Length', range.end - range.start + 1);
    } else {
      res.status(200);
      res.setHeader('Content-Length', asset.size);
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = this.storage.get(asset.blobHash, range ?? undefined);
    stream.on('error', (err) => {
      this.logger.error(`Failed to stream ${asset.blobHash}: ${err.message}`);
      res.destroy(err);
    });
    stream.pipe(res);
  }

  private transformHtml(html: string, page: PageRow, target: Target, key: string | undefined, viaGrant: boolean): string {
    const head: string[] = [];
    const family = this.themes.resolve(page.theme);
    if (family) head.push(themeTags(this.themes.assetBase(), family));
    if ((page.visibility === 'public' || page.visibility === 'unlisted') && !/property=["']og:title["']/i.test(html)) {
      const url = this.pages.pageUrl(page.slug);
      head.push(
        ogTags({
          title: page.ogTitle || page.title,
          description: page.ogDescription || page.description,
          imageUrl: page.ogImagePath ? `${url}${page.ogImagePath.replace(/^\/+/, '')}` : null,
          url,
          siteName: this.config.serviceName,
        }),
      );
    }
    if (viaGrant) head.push(CLEAN_GRANT_SCRIPT);

    const showBanner = page.banner === 'on' || (page.banner === 'inherit' && this.config.sharedViaBanner);
    return injectHtml(html, {
      baseHref: key ? `${target.prefix}~t/${key}/${dirOf(target.inner)}` : undefined,
      head: head.join(''),
      body: showBanner ? bannerScript(`Shared via ${this.config.serviceName}`, this.config.publicUrl) : undefined,
    });
  }

  private deny(req: Request, res: Response, target: Target, isDocument: boolean, onPagesHost: boolean) {
    const { page } = target;
    if (!isDocument) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }
    const pageUrl = onPagesHost ? `${this.config.pagesUrl}${req.originalUrl}` : req.originalUrl;
    const loginUrl = `${this.config.publicUrl}/login?next=${encodeURIComponent(stripGrant(pageUrl))}`;
    res.setHeader('Content-Security-Policy', SHELL_CSP);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');

    if (page.visibility === 'password') {
      res
        .status(401)
        .type('html')
        .send(
          passwordPage({
            serviceName: this.config.serviceName,
            title: 'Password required',
            action: `${target.prefix}~unlock`,
            next: stripGrant(req.originalUrl),
            loginUrl,
          }),
        );
      return;
    }
    // Private page. Signed-out visitors are sent to sign in; signed-in users without access see "not found".
    if (!onPagesHost && req.identity) return this.notFound(res, false);
    if (!onPagesHost) {
      res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    res
      .status(403)
      .type('html')
      .send(
        noticePage({
          serviceName: this.config.serviceName,
          title: 'Private page',
          message: "This page is private. Sign in with an account that has access, or ask the owner to share it with you.",
          action: { label: 'Sign in', href: loginUrl },
        }),
      );
  }

  private async unlock(req: Request, res: Response, target: Target) {
    const { page } = target;
    const form = await readForm(req);
    const next = safePagePath(form.get('next'), target.prefix);
    this.unlockLimiter.consume(`${req.ip}:${page.id}`);
    const ok = page.visibility === 'password' && (await this.auth.verifyPassword(page.passwordHash, form.get('password') ?? ''));
    if (!ok) {
      res.setHeader('Content-Security-Policy', SHELL_CSP);
      res
        .status(401)
        .type('html')
        .send(
          passwordPage({
            serviceName: this.config.serviceName,
            title: 'Password required',
            action: `${target.prefix}~unlock`,
            next,
            error: page.visibility === 'password' ? 'Wrong password.' : 'This page is no longer password protected.',
          }),
        );
      return;
    }
    res.cookie(this.unlockCookieName(page), this.signer.sign('unlock', { pg: page.id, f: this.passwordFingerprint(page) }, UNLOCK_TTL_MS), {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.secureCookies(),
      path: `/${page.slug}/`,
      maxAge: UNLOCK_TTL_MS,
    });
    res.redirect(303, next);
  }

  private secureCookies(): boolean {
    if (this.config.isolation === 'origin' && this.config.pagesUrl) return this.config.pagesUrl.startsWith('https:');
    return this.config.cookieSecure;
  }

  /** App-host side of the origin-mode handshake: tells the pages host whether the viewer has access. */
  async grant(req: Request, res: Response, slug: string, returnUrl: string | undefined) {
    if (!this.pagesHost || !returnUrl) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    const page = await this.pages.findBySlug(slug);
    const expectedPrefix = `${this.config.pagesUrl}/${slug}/`;
    if (!page || !returnUrl.startsWith(expectedPrefix)) {
      res.status(400).type('text/plain').send('Invalid return URL');
      return;
    }
    const url = new URL(returnUrl);
    const role = req.identity ? await this.permissions.pageRole(await this.permissions.context(req.identity), page) : null;
    url.searchParams.set('__pb_grant', role ? this.signer.sign('grant', { pg: page.id }, GRANT_TTL_MS) : 'denied');
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, url.href);
  }

  // ---------- misc ----------

  /**
   * Blank sandboxed document for the editor's live preview. The app posts the draft HTML to it
   * and it document.write()s it, so drafts run with the same sandbox as published pages.
   */
  private servePreview(res: Response) {
    res.setHeader('Content-Security-Policy', `${SANDBOX_CSP}; frame-ancestors 'self'`);
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(PREVIEW_DOC);
  }

  private serveTheme(file: string, res: Response) {
    const root = join(this.config.clientDir, '_theme');
    const full = normalize(join(root, file));
    if (!full.startsWith(root + sep) || !existsSync(full)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    res.setHeader('Content-Type', mime.contentType(full) || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    createReadStream(full).pipe(res);
  }

  private notFound(res: Response, onPagesHost: boolean, message = 'Page not found') {
    if (!onPagesHost && existsSync(this.spaIndex)) {
      res.status(404).setHeader('Cache-Control', 'no-cache');
      res.sendFile(this.spaIndex);
      return;
    }
    res
      .status(404)
      .setHeader('Content-Security-Policy', SHELL_CSP)
      .type('html')
      .send(noticePage({ serviceName: this.config.serviceName, title: 'Not found', message: `${message}.`, action: { label: `Go to ${this.config.serviceName}`, href: this.config.publicUrl } }));
  }
}

function dirOf(inner: string): string {
  const i = inner.lastIndexOf('/');
  return i >= 0 ? inner.slice(0, i + 1) : '';
}

function stripGrant(url: string): string {
  return url.replace(/([?&])__pb_grant=[^&#]*&?/, '$1').replace(/[?&]$/, '');
}

/** Only allows redirecting back inside the same page after unlocking. */
function safePagePath(next: string | null, prefix: string): string {
  if (next && next.startsWith(prefix) && !next.includes('//') && !next.includes('\\')) return next;
  return prefix;
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

async function readForm(req: Request): Promise<URLSearchParams> {
  if (req.body && typeof req.body === 'object' && Object.keys(req.body as object).length) {
    return new URLSearchParams(req.body as Record<string, string>);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 8192) break;
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}
