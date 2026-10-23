import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { parseDuration } from './duration.js';
import { resolveFileEnv } from './secrets.js';

const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === '') return fallback;
      const s = v.toLowerCase();
      if (['1', 'true', 'yes', 'on'].includes(s)) return true;
      if (['0', 'false', 'no', 'off'].includes(s)) return false;
      ctx.addIssue({ code: 'custom', message: `Expected true/false, got "${v}"` });
      return z.NEVER;
    });

const duration = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v, ctx) => {
      try {
        return parseDuration(v);
      } catch (err) {
        ctx.addIssue({ code: 'custom', message: (err as Error).message });
        return z.NEVER;
      }
    });

const list = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const url = z
  .string()
  .url()
  .transform((v) => v.replace(/\/+$/, ''));

const schema = z
  .object({
    NODE_ENV: z.string().default('production'),
    SERVICE_NAME: z.string().min(1).default('Pagebin'),
    PUBLIC_URL: url.default('http://localhost:3000'),
    PAGES_URL: url.optional(),
    PAGE_ISOLATION: z.enum(['sandbox', 'origin']).default('sandbox'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().default('0.0.0.0'),
    DATA_DIR: z.string().default('/data'),
    DATABASE_URL: z.string().optional(),
    SQLITE_PATH: z.string().optional(),
    MIGRATE_ON_START: bool(true),
    STORAGE_DRIVER: z.enum(['local']).default('local'),
    STORAGE_LOCAL_PATH: z.string().optional(),
    MAX_PAGE_SIZE_MB: z.coerce.number().positive().max(1024).default(10),
    MAX_FILES_PER_PAGE: z.coerce.number().int().positive().max(100_000).default(500),
    SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
    SESSION_TTL_DAYS: z.coerce.number().positive().default(30),
    COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
    TRUST_PROXY: z.string().default('false'),
    ASSET_KEY_TTL: duration('6h'),
    SHARED_VIA_BANNER: bool(false),
    DEFAULT_THEME: z.string().default('navigator'),
    ADMIN_USERNAME: z.string().optional(),
    ADMIN_PASSWORD: z.string().optional(),
    ADMIN_EMAIL: z.string().email().optional(),
    PASSWORD_LOGIN_ENABLED: bool(true),
    OIDC_ISSUER: url.optional(),
    OIDC_CLIENT_ID: z.string().optional(),
    OIDC_CLIENT_SECRET: z.string().optional(),
    OIDC_SCOPES: z.string().default('openid profile email'),
    OIDC_BUTTON_LABEL: z.string().default('SSO'),
    OIDC_ALLOWED_DOMAINS: list,
    OIDC_ALLOWED_GROUPS: list,
    OIDC_ADMIN_GROUPS: list,
    OIDC_GROUPS_CLAIM: z.string().default('groups'),
    OAUTH_ENABLED: bool(true),
    OAUTH_ACCESS_TOKEN_TTL: duration('1h'),
    OAUTH_REFRESH_TOKEN_TTL: duration('30d'),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
    CLIENT_DIR: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.PAGE_ISOLATION === 'origin' && !env.PAGES_URL) {
      ctx.addIssue({ code: 'custom', path: ['PAGES_URL'], message: 'PAGE_ISOLATION=origin needs PAGES_URL' });
    }
    if (env.PAGES_URL && new URL(env.PAGES_URL).host === new URL(env.PUBLIC_URL).host) {
      ctx.addIssue({ code: 'custom', path: ['PAGES_URL'], message: 'PAGES_URL must use a different host than PUBLIC_URL' });
    }
    if (env.OIDC_ISSUER && !env.OIDC_CLIENT_ID) {
      ctx.addIssue({ code: 'custom', path: ['OIDC_CLIENT_ID'], message: 'OIDC_ISSUER needs OIDC_CLIENT_ID' });
    }
    if (!!env.ADMIN_USERNAME !== !!env.ADMIN_PASSWORD) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_PASSWORD'], message: 'Set both ADMIN_USERNAME and ADMIN_PASSWORD' });
    }
  });

export type TrustProxy = boolean | number | string[];

function parseTrustProxy(value: string): TrustProxy {
  const v = value.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false' || v === '') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return value.split(',').map((s) => s.trim());
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env) {
  const env = resolveFileEnv(rawEnv);
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  const dataDir = resolve(e.DATA_DIR);
  const isPostgres = !!e.DATABASE_URL && /^postgres(ql)?:\/\//.test(e.DATABASE_URL);
  const publicUrl = new URL(e.PUBLIC_URL);
  const here = dirname(fileURLToPath(import.meta.url));

  return {
    env: e.NODE_ENV,
    serviceName: e.SERVICE_NAME,
    publicUrl: e.PUBLIC_URL,
    publicOrigin: publicUrl.origin,
    pagesUrl: e.PAGES_URL ?? null,
    isolation: e.PAGE_ISOLATION,
    port: e.PORT,
    host: e.HOST,
    dataDir,
    database: isPostgres
      ? ({ dialect: 'postgres', url: e.DATABASE_URL! } as const)
      : ({ dialect: 'sqlite', path: resolve(e.SQLITE_PATH ?? join(dataDir, 'pagebin.db')) } as const),
    migrateOnStart: e.MIGRATE_ON_START,
    storage: { driver: e.STORAGE_DRIVER, localPath: resolve(e.STORAGE_LOCAL_PATH ?? join(dataDir, 'blobs')) },
    limits: { maxPageBytes: Math.round(e.MAX_PAGE_SIZE_MB * 1024 * 1024), maxPageSizeMb: e.MAX_PAGE_SIZE_MB, maxFiles: e.MAX_FILES_PER_PAGE },
    sessionSecret: e.SESSION_SECRET,
    sessionTtlMs: e.SESSION_TTL_DAYS * 86_400_000,
    cookieSecure: e.COOKIE_SECURE === 'auto' ? publicUrl.protocol === 'https:' : e.COOKIE_SECURE === 'true',
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    assetKeyTtlMs: e.ASSET_KEY_TTL,
    sharedViaBanner: e.SHARED_VIA_BANNER,
    defaultTheme: e.DEFAULT_THEME,
    bootstrapAdmin: e.ADMIN_USERNAME
      ? { username: e.ADMIN_USERNAME, password: e.ADMIN_PASSWORD!, email: e.ADMIN_EMAIL ?? null }
      : null,
    passwordLogin: e.PASSWORD_LOGIN_ENABLED,
    oidc: e.OIDC_ISSUER
      ? {
          issuer: e.OIDC_ISSUER,
          clientId: e.OIDC_CLIENT_ID!,
          clientSecret: e.OIDC_CLIENT_SECRET ?? null,
          scopes: e.OIDC_SCOPES,
          buttonLabel: e.OIDC_BUTTON_LABEL,
          allowedDomains: e.OIDC_ALLOWED_DOMAINS.map((d) => d.toLowerCase()),
          allowedGroups: e.OIDC_ALLOWED_GROUPS,
          adminGroups: e.OIDC_ADMIN_GROUPS,
          groupsClaim: e.OIDC_GROUPS_CLAIM,
        }
      : null,
    oauth: {
      enabled: e.OAUTH_ENABLED,
      accessTtlMs: e.OAUTH_ACCESS_TOKEN_TTL,
      refreshTtlMs: e.OAUTH_REFRESH_TOKEN_TTL,
    },
    logLevel: e.LOG_LEVEL,
    clientDir: resolve(e.CLIENT_DIR ?? join(here, '..', '..', 'client')),
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;

/** Injection token for the loaded config. */
export const CONFIG = Symbol('CONFIG');

/** Config with secrets masked, for the admin "system" view. */
export function redactConfig(config: AppConfig) {
  return {
    ...config,
    sessionSecret: '••••••',
    database:
      config.database.dialect === 'postgres'
        ? { dialect: 'postgres', url: config.database.url.replace(/\/\/([^:@/]+)(:[^@/]*)?@/, '//$1:••••@') }
        : config.database,
    bootstrapAdmin: config.bootstrapAdmin ? { ...config.bootstrapAdmin, password: '••••••' } : null,
    oidc: config.oidc ? { ...config.oidc, clientSecret: config.oidc.clientSecret ? '••••••' : null } : null,
  };
}
