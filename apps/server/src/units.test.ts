import { getTableConfig as pgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { Signer } from './common/crypto.js';
import { parseDuration } from './config/duration.js';
import { resolveFileEnv } from './config/secrets.js';
import * as pg from './db/schema.pg.js';
import * as sqlite from './db/schema.sqlite.js';
import { normalizePath, prepareFiles } from './pages/upload.js';
import { injectHtml } from './serving/html.js';

describe('docker-secret env resolution', () => {
  const files: Record<string, string> = { '/run/secrets/db': 'postgres://x\n', '/run/secrets/s': 'secret' };
  const read = (p: string) => {
    if (!(p in files)) throw new Error('ENOENT');
    return files[p]!;
  };

  it('reads X__FILE and FILE__X, trimming one trailing newline', () => {
    expect(resolveFileEnv({ DATABASE_URL__FILE: '/run/secrets/db' }, read).DATABASE_URL).toBe('postgres://x');
    expect(resolveFileEnv({ FILE__SESSION_SECRET: '/run/secrets/s' }, read).SESSION_SECRET).toBe('secret');
  });

  it('keeps plain variables', () => {
    expect(resolveFileEnv({ PORT: '3000' }, read).PORT).toBe('3000');
  });

  it('rejects setting the same variable two ways', () => {
    expect(() => resolveFileEnv({ SESSION_SECRET: 'a', SESSION_SECRET__FILE: '/run/secrets/s' }, read)).toThrow(/only one/);
    expect(() => resolveFileEnv({ FILE__X: '/run/secrets/s', X__FILE: '/run/secrets/s' }, read)).toThrow(/only one/);
  });

  it('reports unreadable files clearly', () => {
    expect(() => resolveFileEnv({ X__FILE: '/missing' }, read)).toThrow(/Could not read X__FILE/);
  });
});

describe('durations', () => {
  it('parses units', () => {
    expect(parseDuration('90s')).toBe(90_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('6h')).toBe(21_600_000);
    expect(parseDuration('30d')).toBe(2_592_000_000);
    expect(() => parseDuration('soon')).toThrow();
  });
});

describe('signed tokens', () => {
  const signer = new Signer('k'.repeat(40));
  it('round-trips and enforces purpose and expiry', () => {
    const t = signer.sign('asset', { pg: 'p1' }, 60_000);
    expect(signer.verify<{ pg: string }>('asset', t)?.pg).toBe('p1');
    expect(signer.verify('unlock', t)).toBeNull();
    expect(signer.verify('asset', `${t}x`)).toBeNull();
    expect(signer.verify('asset', signer.sign('asset', {}, -1))).toBeNull();
    expect(new Signer('other'.repeat(10)).verify('asset', t)).toBeNull();
  });
});

describe('upload paths', () => {
  it('normalizes harmless variations', () => {
    expect(normalizePath('./css/app.css')).toBe('css/app.css');
    expect(normalizePath('/index.html')).toBe('index.html');
    expect(normalizePath('img\\logo.png')).toBe('img/logo.png');
  });

  it('rejects traversal and reserved names', () => {
    expect(() => normalizePath('../etc/passwd')).toThrow();
    expect(() => normalizePath('a//b')).toThrow();
    expect(() => normalizePath('version/index.html')).toThrow(/version/);
    expect(() => normalizePath('~t/x.js')).toThrow(/reserved/);
  });
});

describe('prepareFiles', () => {
  const limits = { maxBytes: 1024 * 1024, maxFiles: 10 };
  const file = (path: string, text = 'x') => ({ path, data: Buffer.from(text) });

  it('unwraps a single top-level folder', () => {
    const r = prepareFiles({ files: [file('site/index.html', '<title>t</title>'), file('site/app.js')] }, limits, { sandbox: true });
    expect(r.files.map((f) => f.path).sort()).toEqual(['app.js', 'index.html']);
  });

  it('turns a lone HTML file into index.html', () => {
    const r = prepareFiles({ files: [file('report.html', '<title>t</title>')] }, limits, { sandbox: true });
    expect(r.files[0]!.path).toBe('index.html');
  });

  it('renders Markdown and keeps the source', () => {
    const r = prepareFiles({ markdown: '# Hi\n\n**bold**' }, limits, { sandbox: true });
    expect(r.fromMarkdown).toBe(true);
    const html = r.files.find((f) => f.path === 'index.html')!.data.toString();
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<title>Hi</title>');
    expect(r.files.some((f) => f.path === 'index.md')).toBe(true);
  });

  it('requires an entry page', () => {
    expect(() => prepareFiles({ files: [file('a.js'), file('b.css')] }, limits, { sandbox: true })).toThrow(/index.html/);
  });

  it('enforces size and file-count limits', () => {
    expect(() => prepareFiles({ html: 'x'.repeat(2 * 1024 * 1024) }, limits, { sandbox: true })).toThrow(/limited/);
    const many = Array.from({ length: 11 }, (_, i) => file(`f${i}.txt`));
    expect(() => prepareFiles({ files: many }, limits, { sandbox: true })).toThrow(/at most/);
  });

  it('warns about absolute paths and storage APIs in sandbox mode', () => {
    const html = '<html><head></head><body><img src="/logo.png"><script>localStorage.x=1</script></body></html>';
    const r = prepareFiles({ html }, limits, { sandbox: true });
    expect(r.warnings.join('\n')).toMatch(/absolute paths/);
    expect(r.warnings.join('\n')).toMatch(/browser storage/);
    expect(r.warnings.join('\n')).toMatch(/no <title>/);
    expect(prepareFiles({ html }, limits, { sandbox: false }).warnings.join('\n')).not.toMatch(/browser storage/);
  });
});

describe('injectHtml', () => {
  it('puts the base tag first in <head> and the banner before </body>', () => {
    const out = injectHtml('<!doctype html><html><head><title>t</title></head><body><p>x</p></body></html>', {
      baseHref: '/s/~t/k/',
      head: '<link rel="stylesheet" href="/_theme/pagebin.css">',
      body: '<script>banner</script>',
    });
    expect(out.indexOf('<base href="/s/~t/k/">')).toBeLessThan(out.indexOf('<title>'));
    expect(out.indexOf('pagebin.css')).toBeLessThan(out.indexOf('<title>'));
    expect(out).toMatch(/<script>banner<\/script><\/body>/);
  });

  it('copes with documents that have no head or html tag', () => {
    expect(injectHtml('<html><body>x</body></html>', { head: '<meta x>' })).toContain('<html><head><meta x></head>');
    expect(injectHtml('<!doctype html><p>x</p>', { head: '<meta x>' })).toBe('<!doctype html><meta x><p>x</p>');
    expect(injectHtml('<p>x</p>', { body: '<b>z</b>' })).toBe('<p>x</p><b>z</b>');
  });

  it('escapes the base href', () => {
    expect(injectHtml('<head></head>', { baseHref: '/a"b/' })).toContain('href="/a&quot;b/"');
  });
});

describe('schema parity', () => {
  it('SQLite and Postgres schemas define the same tables and columns', () => {
    const shape = (cfg: { name: string; columns: Array<{ name: string; notNull: boolean }> }) => ({
      name: cfg.name,
      columns: cfg.columns.map((c) => `${c.name}${c.notNull ? '!' : ''}`).sort(),
    });
    const tables = Object.keys(sqlite).filter((k) => typeof (sqlite as Record<string, unknown>)[k] === 'object');
    expect(tables.sort()).toEqual(Object.keys(pg).filter((k) => typeof (pg as Record<string, unknown>)[k] === 'object').sort());
    for (const key of tables) {
      const s = shape(sqliteTable((sqlite as unknown as Record<string, Parameters<typeof sqliteTable>[0]>)[key]!));
      const p = shape(pgTable((pg as unknown as Record<string, Parameters<typeof pgTable>[0]>)[key]!));
      expect(p, key).toEqual(s);
    }
  });
});
