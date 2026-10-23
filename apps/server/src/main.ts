import 'reflect-metadata';
import { type LogLevel, Logger, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module.js';
import { AuthService } from './auth/auth.service.js';
import { type AppConfig, CONFIG } from './config/config.js';
import { ServingService } from './serving/serving.service.js';
import { APP_VERSION } from './version.js';

const LEVELS: LogLevel[] = ['error', 'warn', 'log', 'debug', 'verbose'];

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get<AppConfig>(CONFIG);
  app.useLogger(LEVELS.slice(0, LEVELS.indexOf(config.logLevel) + 1));
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.enableShutdownHooks();

  // Large enough for MCP/JSON uploads of a full page (base64 adds ~33%).
  const bodyLimit = `${Math.ceil(config.limits.maxPageSizeMb * 1.5) + 1}mb`;
  app.useBodyParser('json', { limit: bodyLimit });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: false });

  // Everything under /api, except the MCP endpoint and OAuth discovery documents which clients expect at fixed paths.
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'mcp', method: RequestMethod.ALL },
      { path: '.well-known/{*rest}', method: RequestMethod.GET },
      { path: '.well-known/oauth-authorization-server', method: RequestMethod.GET },
      { path: '.well-known/oauth-protected-resource', method: RequestMethod.GET },
      { path: '.well-known/openid-configuration', method: RequestMethod.GET },
    ],
  });

  // Order matters: these run before Nest's router and before ServeStaticModule.
  const auth = app.get(AuthService);
  const serving = app.get(ServingService);
  app.use(compression());
  app.use(cookieParser());
  app.use(securityHeaders(config));
  app.use((req: Request, _res: Response, next: NextFunction) => {
    auth
      .resolve(req)
      .then((ctx) => {
        req.identity = ctx;
        next();
      })
      .catch(next);
  });
  app.use(serving.middleware);

  await app.listen(config.port, config.host);
  const logger = new Logger('Pagebin');
  logger.log(`${config.serviceName} ${APP_VERSION} listening on ${config.host}:${config.port}`);
  logger.log(`Public URL: ${config.publicUrl} · database: ${config.database.dialect} · isolation: ${config.isolation}`);
}

/** Baseline headers for the app itself. Page responses set their own CSP in ServingService. */
function securityHeaders(config: AppConfig) {
  const pagesOrigin = config.pagesUrl ? new URL(config.pagesUrl).origin : '';
  const appCsp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    `frame-src 'self' ${pagesOrigin}`.trim(),
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    // App routes only (pages overwrite this). Applies to index.html, /_app assets and /api JSON.
    res.setHeader('Content-Security-Policy', appCsp);
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
