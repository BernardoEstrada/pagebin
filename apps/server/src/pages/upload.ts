import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { Marked } from 'marked';
import mime from 'mime-types';

export interface RawFile {
  path: string;
  data: Buffer;
}

export interface UploadLimits {
  maxBytes: number;
  maxFiles: number;
}

export interface PreparedFiles {
  files: Array<RawFile & { contentType: string }>;
  warnings: string[];
  totalSize: number;
  /** True when the page was rendered from Markdown (the source is kept as index.md). */
  fromMarkdown: boolean;
}

const JUNK = [/^__MACOSX\//, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/, /(^|\/)desktop\.ini$/];

/** Normalizes an uploaded path and rejects anything that could escape the page or clash with app URLs. */
export function normalizePath(input: string): string {
  const p = input.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (!p || p.length > 512) throw new BadRequestException(`Invalid file path "${input}".`);
  // Control characters would break URLs and headers.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new BadRequestException(`Invalid characters in "${input}".`);
  const parts = p.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') throw new BadRequestException(`Invalid file path "${input}".`);
  }
  const top = parts[0]!;
  if (parts.length > 1 || top !== 'index.html') {
    if (top === 'version') throw new BadRequestException('A top-level "version" folder is not allowed (it clashes with version URLs).');
    if (top.startsWith('~')) throw new BadRequestException('Top-level names starting with "~" are reserved.');
  }
  return parts.join('/');
}

export function contentTypeFor(path: string): string {
  const type = mime.lookup(path) || 'application/octet-stream';
  return /^(text\/|application\/(javascript|json|xml|manifest\+json)|image\/svg\+xml)/.test(type)
    ? `${type}; charset=utf-8`
    : type;
}

const isHtml = (p: string) => /\.html?$/i.test(p);
const isMarkdown = (p: string) => /\.(md|markdown)$/i.test(p);
const isText = (p: string) => /\.(html?|js|mjs|css|svg|json|txt|md)$/i.test(p);

/** Prepares an upload: normalizes paths, finds the entry page, renders Markdown, validates limits, collects warnings. */
export function prepareFiles(
  input: { files?: RawFile[]; html?: string; markdown?: string; title?: string },
  limits: UploadLimits,
  opts: { sandbox: boolean },
): PreparedFiles {
  let files: RawFile[];
  let fromMarkdown = false;

  if (input.html !== undefined) {
    files = [{ path: 'index.html', data: Buffer.from(input.html, 'utf8') }];
  } else if (input.markdown !== undefined) {
    files = [{ path: 'index.md', data: Buffer.from(input.markdown, 'utf8') }];
  } else {
    files = (input.files ?? []).filter((f) => !JUNK.some((re) => re.test(f.path.replace(/\\/g, '/'))));
  }
  if (!files.length) throw new BadRequestException('The upload is empty.');
  if (files.length > limits.maxFiles) throw new PayloadTooLargeException(`A page can have at most ${limits.maxFiles} files.`);

  files = files.map((f) => ({ path: normalizePathLoose(f.path), data: f.data }));
  files = unwrapSingleFolder(files);

  if (!files.some((f) => f.path === 'index.html')) {
    const htmls = files.filter((f) => isHtml(f.path));
    const mds = files.filter((f) => isMarkdown(f.path));
    if (htmls.length === 1 && !htmls[0]!.path.includes('/')) {
      htmls[0]!.path = 'index.html';
    } else if (!htmls.length && mds.length === 1) {
      const md = mds[0]!;
      md.path = 'index.md';
      files.push({ path: 'index.html', data: Buffer.from(renderMarkdown(md.data.toString('utf8'), input.title), 'utf8') });
      fromMarkdown = true;
    } else {
      throw new BadRequestException('Add an index.html at the top level (or upload a single HTML or Markdown file).');
    }
  }

  // Final strict validation (clashing names, duplicates, limits).
  const seen = new Set<string>();
  let totalSize = 0;
  const out = files.map((f) => {
    const path = normalizePath(f.path);
    if (seen.has(path)) throw new BadRequestException(`Duplicate file "${path}".`);
    seen.add(path);
    totalSize += f.data.length;
    return { path, data: f.data, contentType: contentTypeFor(path) };
  });
  if (totalSize > limits.maxBytes) {
    throw new PayloadTooLargeException(`Pages are limited to ${Math.round(limits.maxBytes / 1024 / 1024)} MB unpacked.`);
  }

  return { files: out, warnings: collectWarnings(out, opts), totalSize, fromMarkdown };
}

/** Like normalizePath but defers the reserved-name checks until after folder unwrapping. */
function normalizePathLoose(input: string): string {
  const p = input.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (!p || p.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new BadRequestException(`Invalid file path "${input}".`);
  }
  return p;
}

/** "site/index.html, site/app.js" → "index.html, app.js" when everything sits in one folder. */
function unwrapSingleFolder(files: RawFile[]): RawFile[] {
  if (files.some((f) => !f.path.includes('/'))) return files;
  const first = files[0]!.path.split('/')[0]!;
  if (!files.every((f) => f.path.startsWith(`${first}/`))) return files;
  return files.map((f) => ({ ...f, path: f.path.slice(first.length + 1) }));
}

function collectWarnings(files: Array<RawFile & { contentType: string }>, opts: { sandbox: boolean }): string[] {
  const warnings = new Set<string>();
  for (const f of files) {
    if (!isText(f.path) || f.data.length > 2 * 1024 * 1024) continue;
    const text = f.data.toString('utf8');
    if (/\.(html?|svg)$/i.test(f.path) && /\s(?:src|href|action|poster)\s*=\s*["']?\/(?!\/)/i.test(text)) {
      warnings.add(
        `${f.path}: uses absolute paths like "/file.js". They point at the site root, not this page — use relative paths ("file.js").`,
      );
    }
    if (/\.css$/i.test(f.path) && /url\(\s*["']?\/(?!\/)/i.test(text)) {
      warnings.add(`${f.path}: uses absolute url(/...) paths. Use relative paths instead.`);
    }
    if (opts.sandbox && /\.(html?|m?js)$/i.test(f.path) && /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/.test(text)) {
      warnings.add(
        `${f.path}: uses browser storage (localStorage/sessionStorage/IndexedDB/cookies). Pages run sandboxed, so these throw — wrap them in try/catch.`,
      );
    }
  }
  const index = files.find((f) => f.path === 'index.html');
  if (index && !/<title[\s>]/i.test(index.data.toString('utf8'))) warnings.add('index.html has no <title>.');
  return [...warnings];
}

const marked = new Marked({ gfm: true, breaks: false });

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Renders Markdown into a standalone, theme-aware HTML document. */
export function renderMarkdown(markdown: string, title?: string): string {
  const body = marked.parse(markdown, { async: false });
  const heading = /^#\s+(.+)$/m.exec(markdown)?.[1];
  const pageTitle = escapeHtml(title || heading || 'Untitled');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; background: var(--color-base-100, Canvas); color: var(--color-base-content, CanvasText);
    font: 16px/1.65 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
  h1, h2, h3, h4 { line-height: 1.25; margin: 2rem 0 0.75rem; }
  h1 { font-size: 2.1rem; margin-top: 0; }
  a { color: var(--color-primary, LinkText); }
  img, video { max-width: 100%; height: auto; }
  pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
  code { background: color-mix(in oklab, currentColor 10%, transparent); padding: 0.1em 0.35em; border-radius: 0.3em; }
  pre { background: var(--color-base-200, color-mix(in oklab, currentColor 8%, transparent)); padding: 1rem; border-radius: 0.5rem; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 1rem 0; padding: 0.25rem 1rem; border-left: 4px solid var(--color-primary, currentColor); opacity: 0.85; }
  table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; }
  th, td { border: 1px solid color-mix(in oklab, currentColor 20%, transparent); padding: 0.4rem 0.7rem; text-align: left; }
  hr { border: 0; border-top: 1px solid color-mix(in oklab, currentColor 20%, transparent); margin: 2rem 0; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}
