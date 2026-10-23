import { RESERVED_SLUGS, SLUG_PATTERN } from './constants.js';

const reserved = new Set<string>(RESERVED_SLUGS);

export function isReservedSlug(slug: string): boolean {
  return reserved.has(slug.toLowerCase());
}

/** Returns an error message, or null when the slug is valid. */
export function validateSlug(slug: string): string | null {
  if (!SLUG_PATTERN.test(slug)) {
    return 'Use 1–64 lowercase letters, digits or dashes, starting with a letter or digit.';
  }
  if (isReservedSlug(slug)) return `"${slug}" is reserved by the app.`;
  return null;
}

/** Turns a title into a slug suggestion. */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
}
