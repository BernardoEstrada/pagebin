import { z } from 'zod';
import {
  BANNER_MODES,
  FEED_SCOPES,
  FEED_SORTS,
  RESOURCE_TYPES,
  ROLES,
  TOKEN_SCOPES,
  USER_ROLES,
  VISIBILITIES,
} from './constants.js';
import { validateSlug } from './slug.js';

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((value, ctx) => {
    const error = validateSlug(value);
    if (error) ctx.addIssue({ code: 'custom', message: error });
  });

const optionalText = (max: number) => z.string().trim().max(max).optional();
const nullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const id = z.string().min(1).max(64);

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, 'Use 2–32 lowercase letters, digits, dots, dashes or underscores.');

export const passwordSchema = z.string().min(8, 'Use at least 8 characters.').max(256);

// ---------- auth ----------
export const loginSchema = z.object({ login: z.string().trim().min(1), password: z.string().min(1) });
export const changePasswordSchema = z.object({
  /** Not needed for accounts that have no password yet (OIDC-only). */
  currentPassword: z.string().optional(),
  newPassword: passwordSchema,
});
export const setupSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  email: z.email().optional(),
  displayName: optionalText(80),
});

// ---------- users ----------
export const createUserSchema = z.object({
  username: usernameSchema,
  email: z.email().optional(),
  displayName: optionalText(80),
  role: z.enum(USER_ROLES).default('member'),
});
export const updateUserSchema = z.object({
  displayName: optionalText(80),
  email: z.email().nullable().optional(),
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(['active', 'disabled']).optional(),
});
export const updateProfileSchema = z.object({
  displayName: optionalText(80),
  email: z.email().nullable().optional(),
});

// ---------- page content ----------
export const fileInputSchema = z.object({
  path: z.string().min(1).max(512),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
export type FileInput = z.infer<typeof fileInputSchema>;

/** Exactly one of html / markdown / files. */
export const pageContentSchema = z
  .object({
    html: z.string().optional(),
    markdown: z.string().optional(),
    files: z.array(fileInputSchema).max(5000).optional(),
  })
  .refine((c) => [c.html, c.markdown, c.files].filter((v) => v !== undefined).length <= 1, {
    message: 'Send only one of html, markdown or files.',
  });
export type PageContentInput = z.infer<typeof pageContentSchema>;

// ---------- pages ----------
const pageMetaFields = {
  title: z.string().trim().min(1).max(200),
  description: optionalText(2000),
  visibility: z.enum(VISIBILITIES).default('private'),
  password: z.string().min(1).max(256).optional(),
  folderId: id.nullable().optional(),
  tagIds: z.array(id).max(50).optional(),
  banner: z.enum(BANNER_MODES).default('inherit'),
  theme: z.string().max(64).nullable().optional(),
  ogTitle: nullableText(200),
  ogDescription: nullableText(500),
  ogImagePath: nullableText(512),
};

export const createPageSchema = z
  .object({ slug, ...pageMetaFields, note: optionalText(500) })
  .refine((p) => p.visibility !== 'password' || !!p.password, {
    message: 'Password pages need a password.',
    path: ['password'],
  });
export type CreatePageInput = z.infer<typeof createPageSchema>;

export const updatePageSchema = z.object({
  slug: slug.optional(),
  title: pageMetaFields.title.optional(),
  description: nullableText(2000),
  visibility: z.enum(VISIBILITIES).optional(),
  password: z.string().min(1).max(256).optional(),
  banner: z.enum(BANNER_MODES).optional(),
  theme: z.string().max(64).nullable().optional(),
  ogTitle: nullableText(200),
  ogDescription: nullableText(500),
  ogImagePath: nullableText(512),
});
export type UpdatePageInput = z.infer<typeof updatePageSchema>;

export const createVersionSchema = z.object({
  note: optionalText(500),
  makeDefault: z.boolean().default(true),
});

export const duplicatePageSchema = z.object({ slug, title: optionalText(200) });
export const setFolderSchema = z.object({ folderId: id.nullable() });

export const feedQuerySchema = z.object({
  scope: z.enum(FEED_SCOPES).default('all'),
  q: z.string().trim().max(200).optional(),
  folderId: id.optional(),
  tagIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').filter(Boolean) : [])),
  sort: z.enum(FEED_SORTS).default('updated'),
  limit: z.coerce.number().int().min(1).max(200).default(60),
  offset: z.coerce.number().int().min(0).default(0),
});
export type FeedQuery = z.infer<typeof feedQuerySchema>;

// ---------- folders & tags ----------
export const createFolderSchema = z.object({ name: z.string().trim().min(1).max(100), parentId: id.nullable().optional() });
export const updateFolderSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  parentId: id.nullable().optional(),
});
export const createTagSchema = z.object({
  name: z.string().trim().min(1).max(50),
  /** Hex color, e.g. "#3b82f6". */
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex color like #3b82f6.')
    .transform((v) => v.toLowerCase())
    .nullable()
    .optional(),
  /** Lucide or Lucide Lab icon name in kebab-case, e.g. "rocket" or "apple-core". */
  icon: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use an icon name like "rocket".')
    .nullable()
    .optional(),
});
export type CreateTagInput = z.infer<typeof createTagSchema>;
export const updateTagSchema = createTagSchema.partial();

// ---------- grants ----------
export const createGrantSchema = z
  .object({
    resourceType: z.enum(RESOURCE_TYPES),
    resourceId: id,
    role: z.enum(ROLES),
    userId: id.optional(),
    email: z.email().optional(),
  })
  .refine((g) => !!g.userId !== !!g.email, { message: 'Send either userId or email.' });
export const updateGrantSchema = z.object({ role: z.enum(ROLES) });

// ---------- tokens ----------
export const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(TOKEN_SCOPES)).min(1),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});

// ---------- oauth ----------
export const oauthDecisionSchema = z.object({
  client_id: z.string(),
  redirect_uri: z.string(),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal('S256'),
  state: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
  approve: z.boolean(),
});
