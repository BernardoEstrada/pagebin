import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { createTokenSchema, type CreatedToken, type TokenScope, type TokenSummary } from '@pagebin/shared';
import { and, desc, eq } from 'drizzle-orm';
import { parseScopes } from '../auth/auth.service.js';
import { newId, randomToken, sha256Hex } from '../common/crypto.js';
import { Auth, type AuthContext, iso, ZodPipe } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';

type TokenRow = Database['t']['apiTokens']['$inferSelect'];

const toSummary = (r: TokenRow): TokenSummary => ({
  id: r.id,
  name: r.name,
  scopes: [...parseScopes(r.scopes)],
  createdAt: r.createdAt.toISOString(),
  lastUsedAt: iso(r.lastUsedAt),
  expiresAt: iso(r.expiresAt),
});

/** Personal API tokens (for scripts and MCP). Managed from the web UI only. */
@Controller('tokens')
export class TokensController {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<TokenSummary[]> {
    const { db, t } = this.database;
    const rows = await db.select().from(t.apiTokens).where(eq(t.apiTokens.userId, auth.user.id)).orderBy(desc(t.apiTokens.createdAt));
    return rows.map(toSummary);
  }

  @Post()
  async create(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(createTokenSchema)) body: { name: string; scopes: TokenScope[]; expiresInDays?: number | null },
  ): Promise<CreatedToken> {
    const { db, t } = this.database;
    const token = `pb_${randomToken(30)}`;
    const row: TokenRow = {
      id: newId(),
      userId: auth.user.id,
      name: body.name,
      tokenHash: sha256Hex(token),
      scopes: JSON.stringify([...new Set(body.scopes)]),
      createdAt: new Date(),
      lastUsedAt: null,
      expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86_400_000) : null,
    };
    await db.insert(t.apiTokens).values(row);
    return { ...toSummary(row), token };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const { db, t } = this.database;
    const deleted = await db
      .delete(t.apiTokens)
      .where(and(eq(t.apiTokens.id, id), eq(t.apiTokens.userId, auth.user.id)))
      .returning({ id: t.apiTokens.id });
    if (!deleted.length) throw new NotFoundException('Token not found.');
  }
}
