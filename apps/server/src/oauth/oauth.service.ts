import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { TOKEN_SCOPES, type OAuthAppSummary, type TokenScope } from '@pagebin/shared';
import { createHash } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { type AppConfig, CONFIG } from '../config/config.js';
import { newId, randomToken, safeEqual, sha256Hex } from '../common/crypto.js';
import { DATABASE, type Database } from '../db/database.js';

const CODE_TTL_MS = 5 * 60_000;
const ALL_SCOPES = TOKEN_SCOPES.join(' ');

export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

export interface AuthorizeParams {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
  scope?: string;
  resource?: string;
}

/** Minimal OAuth 2.1 authorization server for MCP clients: public clients, PKCE S256, DCR, refresh rotation. */
@Injectable()
export class OAuthService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  get issuer(): string {
    return this.config.publicUrl;
  }

  get resource(): string {
    return `${this.config.publicUrl}/mcp`;
  }

  authorizationServerMetadata() {
    const base = this.config.publicUrl;
    return {
      issuer: base,
      authorization_endpoint: `${base}/api/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      revocation_endpoint: `${base}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...TOKEN_SCOPES],
      service_documentation: `${base}/`,
    };
  }

  protectedResourceMetadata() {
    return {
      resource: this.resource,
      authorization_servers: [this.issuer],
      scopes_supported: [...TOKEN_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: this.config.serviceName,
    };
  }

  // ---------- clients ----------

  async register(body: Record<string, unknown>) {
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!redirectUris.length) throw new OAuthError('invalid_redirect_uri', 'redirect_uris is required');
    for (const uri of redirectUris) {
      let parsed: URL;
      try {
        parsed = new URL(uri);
      } catch {
        throw new OAuthError('invalid_redirect_uri', `Invalid redirect URI: ${uri}`);
      }
      if (parsed.hash) throw new OAuthError('invalid_redirect_uri', 'Redirect URIs must not contain a fragment');
      if (['javascript:', 'data:', 'file:'].includes(parsed.protocol)) {
        throw new OAuthError('invalid_redirect_uri', `Unsupported redirect URI scheme: ${parsed.protocol}`);
      }
    }
    const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'MCP client';
    const clientId = `pbc_${randomToken(18)}`;
    const now = new Date();
    const { db, t } = this.database;
    await db.insert(t.oauthClients).values({ id: newId(), clientId, name, redirectUris: JSON.stringify(redirectUris), createdAt: now });
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  async getClient(clientId: string) {
    const { db, t } = this.database;
    const [client] = await db.select().from(t.oauthClients).where(eq(t.oauthClients.clientId, clientId)).limit(1);
    if (!client) throw new OAuthError('invalid_client', 'Unknown client');
    return { ...client, redirectUris: JSON.parse(client.redirectUris) as string[] };
  }

  /** Validates an authorization request. Errors here must not redirect (the redirect URI is untrusted). */
  async validateAuthorize(p: AuthorizeParams) {
    if (!this.config.oauth.enabled) throw new OAuthError('access_denied', 'OAuth is disabled on this server', 403);
    const client = await this.getClient(p.client_id);
    if (!client.redirectUris.includes(p.redirect_uri)) throw new OAuthError('invalid_request', 'redirect_uri is not registered');
    if (p.code_challenge_method !== 'S256' || !p.code_challenge || p.code_challenge.length < 43) {
      throw new OAuthError('invalid_request', 'PKCE with S256 is required');
    }
    return { client, scopes: this.normalizeScopes(p.scope) };
  }

  normalizeScopes(scope: string | undefined): TokenScope[] {
    const requested = (scope || ALL_SCOPES).split(/\s+/).filter(Boolean);
    const valid = requested.filter((s): s is TokenScope => (TOKEN_SCOPES as readonly string[]).includes(s));
    return valid.length ? [...new Set(valid)] : [...TOKEN_SCOPES];
  }

  async issueCode(userId: string, p: AuthorizeParams, scopes: TokenScope[]): Promise<string> {
    const code = randomToken(32);
    const { db, t } = this.database;
    await db.insert(t.oauthCodes).values({
      codeHash: sha256Hex(code),
      clientId: p.client_id,
      userId,
      codeChallenge: p.code_challenge,
      scopes: scopes.join(' '),
      redirectUri: p.redirect_uri,
      resource: p.resource ?? null,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    });
    return code;
  }

  // ---------- tokens ----------

  async exchangeCode(body: Record<string, string | undefined>) {
    const { code, redirect_uri, client_id, code_verifier } = body;
    if (!code || !redirect_uri || !client_id || !code_verifier) {
      throw new OAuthError('invalid_request', 'code, redirect_uri, client_id and code_verifier are required');
    }
    const { db, t } = this.database;
    const codeHash = sha256Hex(code);
    // Single use: delete as we read.
    const [row] = await db.delete(t.oauthCodes).where(eq(t.oauthCodes.codeHash, codeHash)).returning();
    if (!row || row.expiresAt < new Date()) throw new OAuthError('invalid_grant', 'Code is invalid or expired');
    if (row.clientId !== client_id || row.redirectUri !== redirect_uri) throw new OAuthError('invalid_grant', 'Code was issued to another client');
    const challenge = createHash('sha256').update(code_verifier).digest('base64url');
    if (!safeEqual(challenge, row.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    return this.issueTokens(row.clientId, row.userId, row.scopes);
  }

  async refresh(body: Record<string, string | undefined>) {
    const { refresh_token, client_id } = body;
    if (!refresh_token || !client_id) throw new OAuthError('invalid_request', 'refresh_token and client_id are required');
    const { db, t } = this.database;
    const [row] = await db
      .select()
      .from(t.oauthTokens)
      .where(
        and(
          eq(t.oauthTokens.refreshHash, sha256Hex(refresh_token)),
          isNull(t.oauthTokens.revokedAt),
          gt(t.oauthTokens.refreshExpiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!row || row.clientId !== client_id) throw new OAuthError('invalid_grant', 'Refresh token is invalid or expired');
    // Rotation: the old pair stops working.
    await db.update(t.oauthTokens).set({ revokedAt: new Date() }).where(eq(t.oauthTokens.id, row.id));
    return this.issueTokens(row.clientId, row.userId, row.scopes);
  }

  private async issueTokens(clientId: string, userId: string, scopes: string) {
    const access = `pbo_${randomToken(32)}`;
    const refresh = `pbr_${randomToken(32)}`;
    const now = Date.now();
    const { db, t } = this.database;
    await db.insert(t.oauthTokens).values({
      id: newId(),
      accessHash: sha256Hex(access),
      refreshHash: sha256Hex(refresh),
      clientId,
      userId,
      scopes,
      createdAt: new Date(now),
      expiresAt: new Date(now + this.config.oauth.accessTtlMs),
      refreshExpiresAt: new Date(now + this.config.oauth.refreshTtlMs),
    });
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: Math.floor(this.config.oauth.accessTtlMs / 1000),
      refresh_token: refresh,
      scope: scopes,
    };
  }

  async revoke(token: string | undefined): Promise<void> {
    if (!token) return;
    const { db, t } = this.database;
    const hash = sha256Hex(token);
    const now = new Date();
    await db.update(t.oauthTokens).set({ revokedAt: now }).where(eq(t.oauthTokens.accessHash, hash));
    await db.update(t.oauthTokens).set({ revokedAt: now }).where(eq(t.oauthTokens.refreshHash, hash));
  }

  // ---------- user-facing ----------

  async listApps(userId: string): Promise<OAuthAppSummary[]> {
    const { db, t } = this.database;
    const rows = await db
      .select({ clientId: t.oauthTokens.clientId, name: t.oauthClients.name, createdAt: t.oauthTokens.createdAt })
      .from(t.oauthTokens)
      .innerJoin(t.oauthClients, eq(t.oauthClients.clientId, t.oauthTokens.clientId))
      .where(and(eq(t.oauthTokens.userId, userId), isNull(t.oauthTokens.revokedAt), gt(t.oauthTokens.refreshExpiresAt, new Date())))
      .orderBy(desc(t.oauthTokens.createdAt));
    const seen = new Map<string, OAuthAppSummary>();
    for (const r of rows) {
      if (!seen.has(r.clientId)) seen.set(r.clientId, { clientId: r.clientId, name: r.name, lastAuthorizedAt: r.createdAt.toISOString() });
    }
    return [...seen.values()];
  }

  async revokeApp(userId: string, clientId: string): Promise<void> {
    const { db, t } = this.database;
    const res = await db
      .update(t.oauthTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(t.oauthTokens.userId, userId), eq(t.oauthTokens.clientId, clientId), isNull(t.oauthTokens.revokedAt)))
      .returning({ id: t.oauthTokens.id });
    if (!res.length) throw new NotFoundException('No active authorization for that app.');
  }

  assertEnabled() {
    if (!this.config.oauth.enabled) throw new BadRequestException('OAuth is disabled on this server.');
  }
}
