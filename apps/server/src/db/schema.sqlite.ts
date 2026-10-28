// SQLite schema. Must stay column-for-column identical to schema.pg.ts (a unit test checks this).
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const ts = (name: string) => integer(name, { mode: 'timestamp_ms' });
const bool = (name: string) => integer(name, { mode: 'boolean' });

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  email: text('email').unique(),
  emailVerified: bool('email_verified').notNull().default(false),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash'),
  role: text('role', { enum: ['admin', 'member'] }).notNull().default('member'),
  status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
  mustChangePassword: bool('must_change_password').notNull().default(false),
  authSource: text('auth_source', { enum: ['local', 'oidc'] }).notNull().default('local'),
  createdAt: ts('created_at').notNull(),
  lastLoginAt: ts('last_login_at'),
});

export const oidcIdentities = sqliteTable(
  'oidc_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('oidc_identities_issuer_subject').on(t.issuer, t.subject)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull(),
    expiresAt: ts('expires_at').notNull(),
    lastSeenAt: ts('last_seen_at').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
  },
  (t) => [index('sessions_user').on(t.userId)],
);

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    scopes: text('scopes').notNull(),
    createdAt: ts('created_at').notNull(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
  },
  (t) => [index('api_tokens_user').on(t.userId)],
);

export const folders = sqliteTable(
  'folders',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    parentId: text('parent_id'),
    path: text('path').notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [index('folders_parent').on(t.parentId), index('folders_path').on(t.path)],
);

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nameLower: text('name_lower').notNull().unique(),
  color: text('color'),
  icon: text('icon'),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull(),
});

export const pages = sqliteTable(
  'pages',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    description: text('description'),
    visibility: text('visibility', { enum: ['public', 'unlisted', 'private', 'password'] }).notNull(),
    passwordHash: text('password_hash'),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    defaultVersionId: text('default_version_id'),
    banner: text('banner', { enum: ['inherit', 'on', 'off'] }).notNull().default('inherit'),
    theme: text('theme'),
    ogTitle: text('og_title'),
    ogDescription: text('og_description'),
    ogImagePath: text('og_image_path'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('pages_folder').on(t.folderId), index('pages_visibility').on(t.visibility)],
);

export const pageVersions = sqliteTable(
  'page_versions',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull(),
    note: text('note'),
    totalSize: integer('total_size').notNull(),
    fileCount: integer('file_count').notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('page_versions_page_hash').on(t.pageId, t.hash)],
);

export const blobs = sqliteTable('blobs', {
  hash: text('hash').primaryKey(),
  size: integer('size').notNull(),
  storageDriver: text('storage_driver').notNull(),
  createdAt: ts('created_at').notNull(),
});

export const pageAssets = sqliteTable(
  'page_assets',
  {
    id: text('id').primaryKey(),
    versionId: text('version_id').notNull().references(() => pageVersions.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    blobHash: text('blob_hash').notNull().references(() => blobs.hash),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
  },
  (t) => [uniqueIndex('page_assets_version_path').on(t.versionId, t.path), index('page_assets_blob').on(t.blobHash)],
);

export const pageTags = sqliteTable(
  'page_tags',
  {
    pageId: text('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
    tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.tagId] }), index('page_tags_tag').on(t.tagId)],
);

export const grants = sqliteTable(
  'grants',
  {
    id: text('id').primaryKey(),
    resourceType: text('resource_type', { enum: ['page', 'folder', 'tag'] }).notNull(),
    resourceId: text('resource_id').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    pendingEmail: text('pending_email'),
    role: text('role', { enum: ['viewer', 'owner'] }).notNull(),
    grantedBy: text('granted_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('grants_resource_user').on(t.resourceType, t.resourceId, t.userId),
    uniqueIndex('grants_resource_email').on(t.resourceType, t.resourceId, t.pendingEmail),
    index('grants_user').on(t.userId),
    index('grants_email').on(t.pendingEmail),
  ],
);

export const pins = sqliteTable(
  'pins',
  {
    id: text('id').primaryKey(),
    pageId: text('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
    /** A user id, or "*" for "pinned for everyone". */
    scopeKey: text('scope_key').notNull(),
    pinnedBy: text('pinned_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('pins_page_scope').on(t.pageId, t.scopeKey), index('pins_scope').on(t.scopeKey)],
);

export const oauthClients = sqliteTable('oauth_clients', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().unique(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').notNull(),
  createdAt: ts('created_at').notNull(),
});

export const oauthCodes = sqliteTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeChallenge: text('code_challenge').notNull(),
  scopes: text('scopes').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  resource: text('resource'),
  expiresAt: ts('expires_at').notNull(),
});

export const oauthTokens = sqliteTable(
  'oauth_tokens',
  {
    id: text('id').primaryKey(),
    accessHash: text('access_hash').notNull().unique(),
    refreshHash: text('refresh_hash').notNull().unique(),
    clientId: text('client_id').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    scopes: text('scopes').notNull(),
    createdAt: ts('created_at').notNull(),
    expiresAt: ts('expires_at').notNull(),
    refreshExpiresAt: ts('refresh_expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('oauth_tokens_user').on(t.userId)],
);
