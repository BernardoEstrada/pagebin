import { describe, expect, it } from 'vitest';
import { isReservedSlug, slugify, validateSlug } from './slug.js';

describe('validateSlug', () => {
  it('accepts simple slugs', () => {
    expect(validateSlug('q3-report')).toBeNull();
    expect(validateSlug('a')).toBeNull();
    expect(validateSlug('9lives')).toBeNull();
  });

  it('rejects bad characters, leading dashes and long slugs', () => {
    expect(validateSlug('Q3')).not.toBeNull();
    expect(validateSlug('-x')).not.toBeNull();
    expect(validateSlug('a_b')).not.toBeNull();
    expect(validateSlug('a'.repeat(65))).not.toBeNull();
    expect(validateSlug('')).not.toBeNull();
  });

  it('rejects reserved slugs', () => {
    for (const s of ['api', 'mcp', 'login', 'admin', 'new', 'manage']) {
      expect(isReservedSlug(s)).toBe(true);
      expect(validateSlug(s)).toMatch(/reserved/);
    }
  });
});

describe('slugify', () => {
  it('builds a slug from a title', () => {
    expect(slugify('  Q3 Report — Final!! ')).toBe('q3-report-final');
    expect(slugify('Ünïcödé Café')).toBe('unicode-cafe');
  });
});
