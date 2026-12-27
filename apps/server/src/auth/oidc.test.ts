import { createServer, type Server } from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Signer } from '../common/crypto.js';
import { setup } from '../test/helpers.js';
import { UsersService } from '../users/users.service.js';
import { OidcService } from './oidc.service.js';

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

describe('OIDC sign-in', () => {
  let env: Awaited<ReturnType<typeof setup>>;
  let idp: Server;
  let issuer: string;
  let users: UsersService;
  let claims: Record<string, unknown> = {};
  let nonce = '';
  let challenge = '';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

  beforeAll(async () => {
    env = await setup();
    users = new UsersService(env.database, env.config, env.auth, env.grants);
    // A minimal provider: discovery, keys, token and userinfo.
    idp = createServer((req, res) => {
      const json = (v: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(v));
      };
      if (req.url === '/.well-known/openid-configuration') {
        return json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ['RS256'],
        });
      }
      if (req.url === '/jwks') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] });
      if (req.url === '/userinfo') return json(claims);
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const verifier = new URLSearchParams(body).get('code_verifier') ?? '';
        if (createHash('sha256').update(verifier).digest('base64url') !== challenge) {
          res.statusCode = 400;
          return json({ error: 'invalid_grant' });
        }
        const now = Math.floor(Date.now() / 1000);
        const head = b64({ alg: 'RS256', kid: 'k' });
        const payload = b64({ iss: issuer, aud: 'pagebin', sub: claims.sub, iat: now, exp: now + 60, nonce });
        const signature = sign('RSA-SHA256', Buffer.from(`${head}.${payload}`), privateKey).toString('base64url');
        json({ access_token: 'at', token_type: 'Bearer', expires_in: 60, id_token: `${head}.${payload}.${signature}` });
      });
    });
    await new Promise<void>((done) => idp.listen(0, '127.0.0.1', done));
    issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    idp.closeAllConnections();
    idp.close();
    await env.close();
  });

  async function signIn(who: Record<string, unknown>) {
    claims = who;
    const config = {
      ...env.config,
      oidc: {
        issuer,
        clientId: 'pagebin',
        clientSecret: 'secret',
        scopes: 'openid profile email',
        buttonLabel: 'SSO',
        allowedDomains: [],
        allowedGroups: [],
        adminGroups: ['pagebin-admins'],
        groupsClaim: 'groups',
      },
    };
    const oidc = new OidcService(config, new Signer(config.sessionSecret), users);
    const { url, cookie } = await oidc.start('/');
    const params = new URL(url).searchParams;
    nonce = params.get('nonce')!;
    challenge = params.get('code_challenge')!;
    return (await oidc.finish(`/api/auth/oidc/callback?code=c&state=${params.get('state')}`, cookie)).user;
  }

  it('creates a member on first sign-in and reuses it afterwards', async () => {
    const who = { sub: 'ana', email: 'ana@example.com', email_verified: true, name: 'Ana', preferred_username: 'ana' };
    const user = await signIn(who);
    expect(user).toMatchObject({ username: 'ana', role: 'member', authSource: 'oidc', mustChangePassword: false });
    expect((await signIn(who)).id).toBe(user.id);
  });

  it('creates an admin from an admin group', async () => {
    expect((await signIn({ sub: 'root', preferred_username: 'root', groups: ['pagebin-admins'] })).role).toBe('admin');
  });

  it('creates users with an unverified email, no email, or a taken username', async () => {
    expect((await signIn({ sub: 'b1', email: 'bo@example.com', email_verified: false, preferred_username: 'bo' })).username).toBe('bo');
    expect((await signIn({ sub: 'b2', preferred_username: 'bo' })).username).toBe('bo2');
    expect((await signIn({ sub: 'b3' })).username).toBe('user');
  });

  it('creates a separate account when an unverified email belongs to someone else', async () => {
    const kim = await env.user('kim');
    const user = await signIn({ sub: 'kim', email: 'kim@example.com', email_verified: false, preferred_username: 'kim' });
    expect(user).toMatchObject({ username: 'kim2', email: null, role: 'member' });
    expect(user.id).not.toBe(kim.user.id);
  });

  it('links to the existing account when the email is verified', async () => {
    const lee = await env.user('lee');
    expect((await signIn({ sub: 'lee', email: 'lee@example.com', email_verified: true })).id).toBe(lee.user.id);
  });

  it('skips the initial password on admin-created accounts and drops the temporary one', async () => {
    const { user, temporaryPassword } = await users.createWithTempPassword({ username: 'mia', email: 'mia@example.com', role: 'member' });
    const who = { sub: 'mia', email: 'mia@example.com', email_verified: true };
    expect(await signIn(who)).toMatchObject({ id: user.id, mustChangePassword: false, authSource: 'oidc' });
    expect(await users.byId(user.id)).toMatchObject({ mustChangePassword: false, passwordHash: null, authSource: 'oidc' });
    await expect(env.auth.checkCredentials('mia', temporaryPassword)).rejects.toThrow('Wrong username or password.');

    // Same after an admin resets the password of an account that is already linked.
    await users.resetPassword(user.id);
    expect((await signIn(who)).mustChangePassword).toBe(false);
  });

  it('keeps a password the user chose', async () => {
    const { user } = await users.createWithTempPassword({ username: 'noa', email: 'noa@example.com', role: 'member' });
    await env.database.db.update(env.database.t.users).set({ mustChangePassword: false }).where(eq(env.database.t.users.id, user.id));
    await signIn({ sub: 'noa', email: 'noa@example.com', email_verified: true });
    expect(await users.byId(user.id)).toMatchObject({ authSource: 'local', passwordHash: expect.any(String) });
  });
});
