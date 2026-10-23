import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
  type PipeTransform,
  SetMetadata,
} from '@nestjs/common';
import type { TokenScope } from '@pagebin/shared';
import type { Request } from 'express';
import type { ZodType } from 'zod';
import type { Schema } from '../db/database.js';

export type UserRow = Schema['users']['$inferSelect'];

export interface AuthContext {
  user: UserRow;
  via: 'session' | 'token' | 'oauth';
  scopes: ReadonlySet<TokenScope>;
  sessionId?: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    identity?: AuthContext | null;
  }
}

export type AppRequest = Request;

/** Validates and transforms a request part with a zod schema. */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const result = this.schema.safeParse(value ?? {});
    if (!result.success) {
      const issue = result.error.issues[0];
      const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
      throw new BadRequestException(`${where}${issue?.message ?? 'Invalid input'}`);
    }
    return result.data;
  }
}

/** The signed-in user's auth context, or null for anonymous requests. */
export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext | null => {
  return ctx.switchToHttp().getRequest<Request>().identity ?? null;
});

export const IS_PUBLIC = 'pagebin:public';
/** Endpoint works without signing in. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ADMIN_ONLY = 'pagebin:admin';
export const AdminOnly = () => SetMetadata(ADMIN_ONLY, true);

export const REQUIRED_SCOPE = 'pagebin:scope';
/** Scope a token/OAuth caller needs. Session callers always pass. */
export const RequireScope = (scope: TokenScope) => SetMetadata(REQUIRED_SCOPE, scope);

export const ALLOW_PENDING_PASSWORD = 'pagebin:allow-pending-password';
/** Endpoint stays reachable while the user must still change a temporary password. */
export const AllowPendingPassword = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);

export const SKIP_CSRF = 'pagebin:skip-csrf';
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
