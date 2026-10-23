import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { TOKEN_SCOPES, type TokenScope } from '@pagebin/shared';
import { and, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { type AppConfig, CONFIG } from '../config/config.js';
import { newId, randomToken, sha256Hex } from '../common/crypto.js';
import type { AuthContext, UserRow } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';

export const SESSION_COOKIE = 'pagebin_session';
const SEEN_UPDATE_INTERVAL_MS = 5 * 60_000;
const ALL_SCOPES = new Set<TokenScope>(TOKEN_SCOPES);

export function parseScopes(value: string): Set<TokenScope> {
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    raw = value.split(/[\s,]+/);
  }
  const list = Array.isArray(raw) ? raw : [];
  return new Set(list.filter((s): s is TokenScope => ALL_SCOPES.has(s as TokenScope)));
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  hashPassword(password: string): Promise<string> {
    return hash(password);
  }

  async verifyPassword(passwordHash: string | null, password: string): Promise<boolean> {
    if (!passwordHash) return false;
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Finds an active local user by username or email and checks the password. */
  async checkCredentials(login: string, password: string): Promise<UserRow> {
    const { db, t } = this.database;
    const key = login.trim().toLowerCase();
    const [user] = await db
      .select()
      .from(t.users)
      .where(or(eq(t.users.username, key), eq(sql`lower(${t.users.email})`, key)))
      .limit(1);
    // Always run a hash verification so response time doesn't reveal whether the user exists.
    const ok = await this.verifyPassword(user?.passwordHash ?? DUMMY_HASH, password);
    if (!user || !ok || user.status !== 'active') {
      throw new UnauthorizedException('Wrong username or password.');
    }
    return user;
  }

  // ---------- sessions ----------

  async startSession(user: UserRow, req: Request, res: Response): Promise<void> {
    const { db, t } = this.database;
    const token = randomToken();
    const now = new Date();
    await db.insert(t.sessions).values({
      id: sha256Hex(token),
      userId: user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + this.config.sessionTtlMs),
      userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
      ip: req.ip ?? null,
    });
    await db.update(t.users).set({ lastLoginAt: now }).where(eq(t.users.id, user.id));
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.cookieSecure,
      path: '/',
      maxAge: this.config.sessionTtlMs,
    });
  }

  async endSession(req: Request, res: Response): Promise<void> {
    const sessionId = req.identity?.sessionId;
    if (sessionId) {
      const { db, t } = this.database;
      await db.delete(t.sessions).where(eq(t.sessions.id, sessionId));
    }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  async revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
    const { db, t } = this.database;
    const cond = exceptSessionId
      ? and(eq(t.sessions.userId, userId), ne(t.sessions.id, exceptSessionId))
      : eq(t.sessions.userId, userId);
    await db.delete(t.sessions).where(cond);
  }

  /** Resolves the caller from the session cookie or a bearer token. */
  async resolve(req: Request): Promise<AuthContext | null> {
    const header = req.get('authorization');
    if (header?.toLowerCase().startsWith('bearer ')) {
      return this.resolveBearer(header.slice(7).trim());
    }
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) return null;
    return this.resolveSession(token);
  }

  private async resolveSession(token: string): Promise<AuthContext | null> {
    const { db, t } = this.database;
    const id = sha256Hex(token);
    const now = new Date();
    const [row] = await db
      .select({ session: t.sessions, user: t.users })
      .from(t.sessions)
      .innerJoin(t.users, eq(t.users.id, t.sessions.userId))
      .where(and(eq(t.sessions.id, id), gt(t.sessions.expiresAt, now)))
      .limit(1);
    if (!row || row.user.status !== 'active') return null;
    if (now.getTime() - row.session.lastSeenAt.getTime() > SEEN_UPDATE_INTERVAL_MS) {
      await db.update(t.sessions).set({ lastSeenAt: now }).where(eq(t.sessions.id, id));
    }
    return { user: row.user, via: 'session', scopes: ALL_SCOPES, sessionId: id };
  }

  async resolveBearer(token: string): Promise<AuthContext | null> {
    const { db, t } = this.database;
    const now = new Date();
    const tokenHash = sha256Hex(token);

    if (token.startsWith('pb_')) {
      const [row] = await db
        .select({ token: t.apiTokens, user: t.users })
        .from(t.apiTokens)
        .innerJoin(t.users, eq(t.users.id, t.apiTokens.userId))
        .where(
          and(eq(t.apiTokens.tokenHash, tokenHash), or(isNull(t.apiTokens.expiresAt), gt(t.apiTokens.expiresAt, now))),
        )
        .limit(1);
      if (!row || row.user.status !== 'active') return null;
      if (!row.token.lastUsedAt || now.getTime() - row.token.lastUsedAt.getTime() > SEEN_UPDATE_INTERVAL_MS) {
        await db.update(t.apiTokens).set({ lastUsedAt: now }).where(eq(t.apiTokens.id, row.token.id));
      }
      return { user: row.user, via: 'token', scopes: parseScopes(row.token.scopes) };
    }

    if (token.startsWith('pbo_') && this.config.oauth.enabled) {
      const [row] = await db
        .select({ token: t.oauthTokens, user: t.users })
        .from(t.oauthTokens)
        .innerJoin(t.users, eq(t.users.id, t.oauthTokens.userId))
        .where(
          and(
            eq(t.oauthTokens.accessHash, tokenHash),
            gt(t.oauthTokens.expiresAt, now),
            isNull(t.oauthTokens.revokedAt),
          ),
        )
        .limit(1);
      if (!row || row.user.status !== 'active') return null;
      return { user: row.user, via: 'oauth', scopes: parseScopes(row.token.scopes) };
    }
    return null;
  }

  async purgeExpired(): Promise<void> {
    const { db, t } = this.database;
    const now = new Date();
    await db.delete(t.sessions).where(lt(t.sessions.expiresAt, now));
    await db.delete(t.oauthCodes).where(lt(t.oauthCodes.expiresAt, now));
    await db.delete(t.oauthTokens).where(lt(t.oauthTokens.refreshExpiresAt, now));
  }

  newUserId(): string {
    return newId();
  }
}

// argon2id hash of a random string; used to equalize timing for unknown users.
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$J7cYB4K0RZQ3Ue4GmF5yqf2m1Yq4Wp7mXq7pW0mFz6E';
