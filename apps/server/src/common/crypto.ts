import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

export const newId = (): string => uuidv7();

export const sha256Hex = (input: string | Buffer): string => createHash('sha256').update(input).digest('hex');

/** URL-safe random token, e.g. for sessions and API tokens. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** Human-friendly random password: 4 groups of 5 chars from an unambiguous alphabet. */
export function randomPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) {
    if (i > 0 && i % 5 === 0) out += '-';
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Small signed-token helper: base64url(JSON payload) + "." + HMAC.
 * Used for asset keys, unlock cookies, OIDC state and cross-host grants.
 * Every token carries a purpose so one kind can never be replayed as another.
 */
export class Signer {
  constructor(private readonly secret: string) {}

  sign(purpose: string, payload: Record<string, unknown>, ttlMs: number): string {
    const body = Buffer.from(JSON.stringify({ ...payload, p: purpose, e: Date.now() + ttlMs })).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  verify<T extends Record<string, unknown>>(purpose: string, token: string | undefined | null): T | null {
    if (!token) return null;
    const dot = token.lastIndexOf('.');
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    if (!safeEqual(this.mac(body), token.slice(dot + 1))) return null;
    try {
      const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { p: string; e: number };
      if (data.p !== purpose || typeof data.e !== 'number' || data.e < Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }

  private mac(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url').slice(0, 32);
  }
}
