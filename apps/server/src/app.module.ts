import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MulterModule } from '@nestjs/platform-express';
import { ServeStaticModule } from '@nestjs/serve-static';
import { SPA_ROUTE_PREFIXES } from '@pagebin/shared';
import multer from 'multer';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { OidcService } from './auth/oidc.service.js';
import { type AppConfig, CONFIG, loadConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { MaintenanceService } from './maintenance.service.js';
import { McpController } from './mcp/mcp.controller.js';
import { McpTools } from './mcp/mcp.tools.js';
import { MetaController } from './meta/meta.controller.js';
import { OAuthController, WellKnownController } from './oauth/oauth.controller.js';
import { OAuthService } from './oauth/oauth.service.js';
import { FoldersService } from './organize/folders.service.js';
import { GrantsService } from './organize/grants.service.js';
import { FoldersController, GrantsController, TagsController } from './organize/organize.controller.js';
import { TagsService } from './organize/tags.service.js';
import { PagesController } from './pages/pages.controller.js';
import { PagesService } from './pages/pages.service.js';
import { PermissionsService } from './permissions/permissions.service.js';
import { ServingController } from './serving/serving.controller.js';
import { ServingService } from './serving/serving.service.js';
import { ThemesService } from './themes/themes.service.js';
import { TokensController } from './tokens/tokens.controller.js';
import { UsersController } from './users/users.controller.js';
import { UsersService } from './users/users.service.js';

// Read once at module-definition time: ServeStaticModule needs the client path synchronously.
const clientDir = (() => {
  try {
    return loadConfig().clientDir;
  } catch {
    return join(process.cwd(), 'client');
  }
})();

/**
 * Paths the React app owns. `/` plus every SPA route prefix renders index.html; everything else
 * at the top level is a page slug (handled by ServingService) or a static file under /_app.
 */
const spaRoutes = new RegExp(`^/(?:(?:${SPA_ROUTE_PREFIXES.join('|')})(?:/.*)?)?$`);

@Module({
  imports: [
    CoreModule,
    // Serves the built React app: hashed assets under /_app (cached forever), theme files under /_theme,
    // and index.html for SPA routes. /api and /mcp are excluded and never touched.
    ServeStaticModule.forRoot({
      rootPath: clientDir,
      renderPath: spaRoutes,
      exclude: ['/api/{*path}', '/mcp', '/mcp/{*path}'],
      serveStaticOptions: {
        index: false,
        fallthrough: true,
        setHeaders: (res: { setHeader(name: string, value: string): void }, path: string) => {
          if (path.includes('/_app/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else if (path.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
          else if (path.includes('/_theme/')) res.setHeader('Access-Control-Allow-Origin', '*');
        },
      },
    }),
    MulterModule.registerAsync({
      inject: [CONFIG],
      useFactory: (config: AppConfig) => ({
        storage: multer.memoryStorage(),
        limits: {
          fileSize: config.limits.maxPageBytes,
          files: config.limits.maxFiles,
          fieldSize: config.limits.maxPageBytes * 2,
        },
      }),
    }),
  ],
  controllers: [
    AuthController,
    UsersController,
    MetaController,
    PagesController,
    FoldersController,
    TagsController,
    GrantsController,
    TokensController,
    OAuthController,
    WellKnownController,
    McpController,
    ServingController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    AuthService,
    OidcService,
    UsersService,
    PermissionsService,
    PagesService,
    FoldersService,
    TagsService,
    GrantsService,
    OAuthService,
    McpTools,
    ServingService,
    ThemesService,
    MaintenanceService,
  ],
})
export class AppModule {}
