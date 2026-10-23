import type { MetaInfo } from '@pagebin/shared';
import { describe, expect, it } from 'vitest';
import { formatBytes, framePageUrl, safeNext } from './format';

const meta = (over: Partial<MetaInfo> = {}) => ({ isolation: 'sandbox', pagesUrl: null, ...over }) as MetaInfo;

describe('safeNext', () => {
  it('allows same-site paths only', () => {
    expect(safeNext('/manage/x', meta())).toBe('/manage/x');
    expect(safeNext('//evil.com', meta())).toBe('/');
    expect(safeNext('https://evil.com/', meta())).toBe('/');
    expect(safeNext(null, meta())).toBe('/');
  });

  it('allows pages on the configured pages host', () => {
    const m = meta({ pagesUrl: 'http://pages.local' });
    expect(safeNext('http://pages.local/q3/', m)).toBe('http://pages.local/q3/');
    expect(safeNext('http://pages.local.evil.com/', m)).toBe('/');
  });
});

describe('framePageUrl', () => {
  it('uses a relative URL in sandbox mode and the pages host in origin mode', () => {
    const page = { slug: 'q3', url: 'http://pages.local/q3/' };
    expect(framePageUrl(meta(), page)).toBe('/q3/');
    expect(framePageUrl(meta({ isolation: 'origin' }), page)).toBe('http://pages.local/q3/');
  });
});

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
