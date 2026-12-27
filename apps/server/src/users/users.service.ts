import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { AdminUser, Me, TempPasswordResult, UserRole, UserSummary } from '@pagebin/shared';
import { and, asc, eq, like, ne, or, sql } from 'drizzle-orm';
import { AuthService } from '../auth/auth.service.js';
import { type AppConfig, CONFIG } from '../config/config.js';
import { newId, randomPassword } from '../common/crypto.js';
import { iso, type UserRow } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';
import { GrantsService } from '../organize/grants.service.js';

export const toSummary = (u: UserRow): UserSummary => ({ id: u.id, username: u.username, displayName: u.displayName });

export const toMe = (u: UserRow): Me => ({
  ...toSummary(u),
  email: u.email,
  role: u.role,
  mustChangePassword: u.mustChangePassword,
  authSource: u.authSource,
});

export const toAdminUser = (u: UserRow): AdminUser => ({
  ...toMe(u),
  status: u.status,
  createdAt: u.createdAt.toISOString(),
  lastLoginAt: iso(u.lastLoginAt),
});

@Injectable()
export class UsersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly auth: AuthService,
    private readonly grants: GrantsService,
  ) {}

  /** Creates the bootstrap admin from ADMIN_USERNAME / ADMIN_PASSWORD when the database is empty. */
  async onApplicationBootstrap() {
    const admin = this.config.bootstrapAdmin;
    if (!admin || (await this.count()) > 0) return;
    await this.insert({
      username: admin.username.toLowerCase(),
      email: admin.email,
      displayName: admin.username,
      role: 'admin',
      password: admin.password,
      mustChangePassword: false,
    });
    this.logger.log(`Created admin "${admin.username}" from ADMIN_USERNAME`);
  }

  async count(): Promise<number> {
    const { db, t } = this.database;
    const [row] = await db.select({ n: sql<number>`count(*)` }).from(t.users);
    return Number(row?.n ?? 0);
  }

  async byId(id: string): Promise<UserRow> {
    const { db, t } = this.database;
    const [user] = await db.select().from(t.users).where(eq(t.users.id, id)).limit(1);
    if (!user) throw new NotFoundException('User not found.');
    return user;
  }

  async insert(input: {
    username: string;
    email?: string | null;
    emailVerified?: boolean;
    displayName?: string;
    role: UserRole;
    password?: string | null;
    mustChangePassword: boolean;
    authSource?: 'local' | 'oidc';
  }): Promise<UserRow> {
    const { db, t } = this.database;
    const email = input.email?.toLowerCase() ?? null;
    const clash = await db
      .select({ username: t.users.username, email: t.users.email })
      .from(t.users)
      .where(email ? or(eq(t.users.username, input.username), eq(t.users.email, email)) : eq(t.users.username, input.username))
      .limit(1);
    if (clash[0]) {
      throw new ConflictException(clash[0].username === input.username ? 'That username is taken.' : 'That email is already in use.');
    }
    const user: UserRow = {
      id: newId(),
      username: input.username,
      email,
      emailVerified: input.emailVerified ?? !!email,
      displayName: input.displayName?.trim() || input.username,
      passwordHash: input.password ? await this.auth.hashPassword(input.password) : null,
      role: input.role,
      status: 'active',
      mustChangePassword: input.mustChangePassword,
      authSource: input.authSource ?? 'local',
      createdAt: new Date(),
      lastLoginAt: null,
    };
    await db.insert(t.users).values(user);
    if (user.email && user.emailVerified) await this.grants.activatePending(user);
    return user;
  }

  // ---------- admin ----------

  async list(): Promise<AdminUser[]> {
    const { db, t } = this.database;
    const rows = await db.select().from(t.users).orderBy(asc(t.users.username));
    return rows.map(toAdminUser);
  }

  /** Admin-created accounts get a random temporary password the user must change on first sign-in. */
  async createWithTempPassword(input: { username: string; email?: string; displayName?: string; role: UserRole }): Promise<TempPasswordResult> {
    const temporaryPassword = randomPassword();
    const user = await this.insert({ ...input, password: temporaryPassword, mustChangePassword: true });
    return { user: toAdminUser(user), temporaryPassword };
  }

  async resetPassword(id: string): Promise<TempPasswordResult> {
    const user = await this.byId(id);
    const temporaryPassword = randomPassword();
    const { db, t } = this.database;
    await db
      .update(t.users)
      .set({ passwordHash: await this.auth.hashPassword(temporaryPassword), mustChangePassword: true })
      .where(eq(t.users.id, id));
    await this.auth.revokeAllSessions(id);
    return { user: toAdminUser({ ...user, mustChangePassword: true }), temporaryPassword };
  }

  async update(
    actorId: string,
    id: string,
    input: { displayName?: string; email?: string | null; role?: UserRole; status?: 'active' | 'disabled' },
  ): Promise<AdminUser> {
    const user = await this.byId(id);
    if (id === actorId && (input.role === 'member' || input.status === 'disabled')) {
      throw new BadRequestException("You can't demote or disable yourself.");
    }
    if (user.role === 'admin' && (input.role === 'member' || input.status === 'disabled')) await this.assertAnotherAdmin(id);
    const patch: Partial<UserRow> = {};
    if (input.displayName !== undefined) patch.displayName = input.displayName || user.username;
    if (input.role) patch.role = input.role;
    if (input.status) patch.status = input.status;
    if (input.email !== undefined) {
      patch.email = input.email?.toLowerCase() ?? null;
      patch.emailVerified = !!patch.email;
      await this.assertEmailFree(patch.email, id);
    }
    const { db, t } = this.database;
    await db.update(t.users).set(patch).where(eq(t.users.id, id));
    if (input.status === 'disabled') await this.auth.revokeAllSessions(id);
    const updated = { ...user, ...patch };
    if (patch.email) await this.grants.activatePending(updated);
    return toAdminUser(updated);
  }

  async remove(actorId: string, id: string): Promise<void> {
    if (id === actorId) throw new BadRequestException("You can't delete yourself.");
    const user = await this.byId(id);
    if (user.role === 'admin') await this.assertAnotherAdmin(id);
    await this.grants.transferOrphans(id, actorId);
    const { db, t } = this.database;
    await db.delete(t.users).where(eq(t.users.id, id));
  }

  private async assertAnotherAdmin(exceptId: string) {
    const { db, t } = this.database;
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(t.users)
      .where(and(eq(t.users.role, 'admin'), eq(t.users.status, 'active'), ne(t.users.id, exceptId)));
    if (Number(row?.n ?? 0) === 0) throw new BadRequestException('There must be at least one active admin.');
  }

  private async assertEmailFree(email: string | null, exceptId: string) {
    if (!email) return;
    const { db, t } = this.database;
    const [row] = await db.select({ id: t.users.id }).from(t.users).where(and(eq(t.users.email, email), ne(t.users.id, exceptId))).limit(1);
    if (row) throw new ConflictException('That email is already in use.');
  }

  // ---------- self-service ----------

  async updateProfile(user: UserRow, input: { displayName?: string; email?: string | null }): Promise<Me> {
    const patch: Partial<UserRow> = {};
    if (input.displayName !== undefined) patch.displayName = input.displayName || user.username;
    if (input.email !== undefined) {
      if (user.authSource === 'oidc') throw new ForbiddenException('Your email comes from your sign-in provider.');
      patch.email = input.email?.toLowerCase() ?? null;
      // Self-entered emails are not verified, so they don't activate pending invitations.
      patch.emailVerified = false;
      await this.assertEmailFree(patch.email, user.id);
    }
    const { db, t } = this.database;
    await db.update(t.users).set(patch).where(eq(t.users.id, user.id));
    return toMe({ ...user, ...patch });
  }

  async changePassword(user: UserRow, current: string | undefined, next: string, sessionId?: string): Promise<void> {
    if (user.passwordHash && !(await this.auth.verifyPassword(user.passwordHash, current ?? ''))) {
      throw new BadRequestException('Your current password is wrong.');
    }
    if (current && current === next) throw new BadRequestException('Choose a new password, not the current one.');
    const { db, t } = this.database;
    await db
      .update(t.users)
      .set({ passwordHash: await this.auth.hashPassword(next), mustChangePassword: false })
      .where(eq(t.users.id, user.id));
    await this.auth.revokeAllSessions(user.id, sessionId);
  }

  async search(q: string): Promise<UserSummary[]> {
    const { db, t } = this.database;
    const term = `%${q.toLowerCase().replace(/[%_]/g, '')}%`;
    const rows = await db
      .select()
      .from(t.users)
      .where(
        and(
          eq(t.users.status, 'active'),
          or(like(t.users.username, term), like(sql`lower(${t.users.displayName})`, term), like(t.users.email, term)),
        ),
      )
      .orderBy(asc(t.users.username))
      .limit(10);
    return rows.map(toSummary);
  }

  // ---------- OIDC ----------

  /** Finds the user for an OIDC identity, linking by verified email or creating the account. */
  async upsertOidcUser(claims: {
    issuer: string;
    subject: string;
    email: string | null;
    emailVerified: boolean;
    name: string | null;
    preferredUsername: string | null;
    isAdmin: boolean;
  }): Promise<UserRow> {
    const { db, t } = this.database;
    const [link] = await db
      .select({ user: t.users })
      .from(t.oidcIdentities)
      .innerJoin(t.users, eq(t.users.id, t.oidcIdentities.userId))
      .where(and(eq(t.oidcIdentities.issuer, claims.issuer), eq(t.oidcIdentities.subject, claims.subject)))
      .limit(1);

    let user = link?.user;
    if (!user && claims.email && claims.emailVerified) {
      [user] = await db.select().from(t.users).where(eq(t.users.email, claims.email.toLowerCase())).limit(1);
    }
    if (!user) {
      // An unverified email can't prove ownership of an account that already uses it, so the new
      // account is created without the email instead of being linked or refused.
      const email = claims.email && (await this.emailTaken(claims.email)) ? null : claims.email;
      user = await this.insert({
        username: await this.freeUsername(claims.preferredUsername ?? claims.email?.split('@')[0] ?? 'user'),
        email,
        emailVerified: claims.emailVerified,
        displayName: claims.name ?? undefined,
        role: claims.isAdmin ? 'admin' : 'member',
        password: null,
        mustChangePassword: false,
        authSource: 'oidc',
      });
    }
    if (!link) {
      await db
        .insert(t.oidcIdentities)
        .values({ id: newId(), userId: user.id, issuer: claims.issuer, subject: claims.subject, createdAt: new Date() })
        .onConflictDoNothing();
    }
    if (this.config.oidc?.adminGroups.length) {
      const role: UserRole = claims.isAdmin ? 'admin' : 'member';
      if (role !== user.role) {
        await db.update(t.users).set({ role }).where(eq(t.users.id, user.id));
        user = { ...user, role };
      }
    }
    if (user.mustChangePassword && user.status === 'active') {
      // The provider vouches for them, so they don't need the temporary password. Drop it instead of
      // leaving a password the admin knows; the account signs in through the provider from now on.
      const patch = { passwordHash: null, mustChangePassword: false, authSource: 'oidc' as const };
      await db.update(t.users).set(patch).where(eq(t.users.id, user.id));
      user = { ...user, ...patch };
    }
    if (user.email && claims.emailVerified) await this.grants.activatePending(user);
    return user;
  }

  private async emailTaken(email: string): Promise<boolean> {
    const { db, t } = this.database;
    const [row] = await db.select({ id: t.users.id }).from(t.users).where(eq(t.users.email, email.toLowerCase())).limit(1);
    return !!row;
  }

  private async freeUsername(base: string): Promise<string> {
    const { db, t } = this.database;
    const clean = base.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z0-9]+/, '').slice(0, 28) || 'user';
    for (let i = 0; i < 1000; i++) {
      const candidate = i === 0 ? (clean.length >= 2 ? clean : `${clean}1`) : `${clean}${i + 1}`;
      const [hit] = await db.select({ id: t.users.id }).from(t.users).where(eq(t.users.username, candidate)).limit(1);
      if (!hit) return candidate;
    }
    return `${clean}-${newId().slice(-6)}`;
  }
}
