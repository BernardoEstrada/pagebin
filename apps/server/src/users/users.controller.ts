import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { createUserSchema, updateUserSchema, type UserRole } from '@pagebin/shared';
import { type AppConfig, CONFIG, redactConfig } from '../config/config.js';
import { AdminOnly, Auth, type AuthContext, ZodPipe } from '../common/http.js';
import { UsersService } from './users.service.js';

@Controller()
export class UsersController {
  constructor(
    private readonly users: UsersService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Any member can look people up to share with them. */
  @Get('users/search')
  search(@Query('q') q = '') {
    return q.trim().length < 1 ? [] : this.users.search(q.trim());
  }

  @Get('users')
  @AdminOnly()
  list() {
    return this.users.list();
  }

  @Post('users')
  @AdminOnly()
  create(@Body(new ZodPipe(createUserSchema)) body: { username: string; email?: string; displayName?: string; role: UserRole }) {
    return this.users.createWithTempPassword(body);
  }

  @Patch('users/:id')
  @AdminOnly()
  update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body(new ZodPipe(updateUserSchema)) body: { displayName?: string; email?: string | null; role?: UserRole; status?: 'active' | 'disabled' },
  ) {
    return this.users.update(auth.user.id, id, body);
  }

  @Post('users/:id/reset-password')
  @AdminOnly()
  resetPassword(@Param('id') id: string) {
    return this.users.resetPassword(id);
  }

  @Delete('users/:id')
  @AdminOnly()
  @HttpCode(204)
  remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.users.remove(auth.user.id, id);
  }

  @Get('admin/system')
  @AdminOnly()
  system() {
    return { config: redactConfig(this.config), node: process.version, uptimeSeconds: Math.round(process.uptime()) };
  }
}
