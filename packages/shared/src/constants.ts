export const VISIBILITIES = ['public', 'unlisted', 'private', 'password'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const ROLES = ['viewer', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const RESOURCE_TYPES = ['page', 'folder', 'tag'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const USER_ROLES = ['admin', 'member'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const BANNER_MODES = ['inherit', 'on', 'off'] as const;
export type BannerMode = (typeof BANNER_MODES)[number];

export const TOKEN_SCOPES = ['pages:read', 'pages:write'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const FEED_SCOPES = ['all', 'mine', 'shared', 'pinned'] as const;
export type FeedScope = (typeof FEED_SCOPES)[number];

export const FEED_SORTS = ['updated', 'created', 'title'] as const;
export type FeedSort = (typeof FEED_SORTS)[number];

/** Header every cookie-authenticated mutating request must carry (CSRF defence). */
export const CSRF_HEADER = 'x-pagebin-request';

/**
 * Top-level paths that can never be page slugs, because the app itself uses them.
 * Shared by the server (routing + validation) and the web app (slug field).
 */
export const RESERVED_SLUGS = [
  'api',
  'mcp',
  '_app',
  '_theme',
  '.well-known',
  'login',
  'logout',
  'setup',
  'change-password',
  'new',
  'manage',
  'folders',
  'tags',
  'settings',
  'admin',
  'oauth',
  'search',
  'health',
  'favicon.ico',
  'robots.txt',
  'manifest.webmanifest',
] as const;

/** First path segments the React app renders (everything else at the top level is a page slug). */
export const SPA_ROUTE_PREFIXES = [
  'login',
  'setup',
  'change-password',
  'new',
  'manage',
  'folders',
  'tags',
  'settings',
  'admin',
  'oauth',
  'search',
] as const;

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
