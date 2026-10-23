import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { changePasswordSchema, loginSchema, setupSchema, updateProfileSchema } from '@pagebin/shared';
import type { Request, Response } from 'express';
import { type AppConfig, CONFIG } from '../config/config.js';
import {
  AllowPendingPassword,
  Auth,
  type AuthContext,
  Public,
  ZodPipe,
} from '../common/http.js';
import { toMe, UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { OIDC_COOKIE, OidcService, safeNext } from './oidc.service.js';
import { RateLimiter } from './rate-limiter.js';

@Controller()
export class AuthController {
  private readonly loginLimiter = new RateLimiter(10, 60_000);

  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly oidc: OidcService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('auth/me')
  @Public()
  @AllowPendingPassword()
  me(@Auth() auth: AuthContext | null) {
    return { user: auth ? toMe(auth.user) : null };
  }

  @Post('auth/login')
  @Public()
  @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(loginSchema)) body: { login: string; password: string }) {
    if (!this.config.passwordLogin && req.query.local !== '1') throw new ForbiddenException('Password sign-in is disabled.');
    const key = `${req.ip}:${body.login.toLowerCase()}`;
    this.loginLimiter.consume(key);
    const user = await this.auth.checkCredentials(body.login, body.password);
    this.loginLimiter.reset(key);
    await this.auth.startSession(user, req, res);
    return { user: toMe(user) };
  }

  @Post('auth/logout')
  @Public()
  @AllowPendingPassword()
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.endSession(req, res);
  }

  @Post('auth/change-password')
  @AllowPendingPassword()
  @HttpCode(204)
  async changePassword(@Auth() auth: AuthContext, @Body(new ZodPipe(changePasswordSchema)) body: { currentPassword?: string; newPassword: string }) {
    this.loginLimiter.consume(`pw:${auth.user.id}`);
    await this.users.changePassword(auth.user, body.currentPassword, body.newPassword, auth.sessionId);
  }

  @Patch('auth/profile')
  updateProfile(@Auth() auth: AuthContext, @Body(new ZodPipe(updateProfileSchema)) body: { displayName?: string; email?: string | null }) {
    return this.users.updateProfile(auth.user, body);
  }

  /** First-run: creates the first admin. Locked once any user exists. */
  @Post('setup')
  @Public()
  async setup(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(setupSchema)) body: { username: string; password: string; email?: string; displayName?: string },
  ) {
    if ((await this.users.count()) > 0) throw new ForbiddenException('Setup is already complete.');
    const user = await this.users.insert({ ...body, role: 'admin', mustChangePassword: false });
    await this.auth.startSession(user, req, res);
    return { user: toMe(user) };
  }

  // ---------- OIDC ----------

  @Get('auth/oidc/start')
  @Public()
  async oidcStart(@Query('next') next: string | undefined, @Res() res: Response) {
    if (!this.oidc.enabled) throw new BadRequestException('OIDC is not configured.');
    const { url, cookie } = await this.oidc.start(next ?? '/');
    res.cookie(OIDC_COOKIE, cookie, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.cookieSecure,
      path: '/api/auth/oidc',
      maxAge: 10 * 60_000,
    });
    res.redirect(url);
  }

  @Get('auth/oidc/callback')
  @Public()
  async oidcCallback(@Req() req: Request, @Res() res: Response) {
    res.clearCookie(OIDC_COOKIE, { path: '/api/auth/oidc' });
    try {
      const { user, next } = await this.oidc.finish(req.originalUrl, req.cookies?.[OIDC_COOKIE] as string | undefined);
      await this.auth.startSession(user, req, res);
      res.redirect(safeNext(next));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign-in failed.';
      res.redirect(`/login?error=${encodeURIComponent(message)}`);
    }
  }
}
