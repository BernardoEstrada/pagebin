import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { oauthDecisionSchema } from '@pagebin/shared';
import type { Response } from 'express';
import { Auth, type AuthContext, Public, SkipCsrf, ZodPipe } from '../common/http.js';
import { RateLimiter } from '../auth/rate-limiter.js';
import { type AuthorizeParams, OAuthError, OAuthService } from './oauth.service.js';

function sendError(res: Response, err: unknown) {
  if (err instanceof OAuthError) {
    res.status(err.status).json({ error: err.error, error_description: err.description });
    return;
  }
  throw err;
}

/** OAuth discovery documents. Served at the root (outside /api) where MCP clients look for them. */
@Controller('.well-known')
export class WellKnownController {
  constructor(private readonly oauth: OAuthService) {}

  @Get(['oauth-authorization-server', 'oauth-authorization-server/{*rest}', 'openid-configuration'])
  @Public()
  authorizationServer(@Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(this.oauth.authorizationServerMetadata());
  }

  @Get(['oauth-protected-resource', 'oauth-protected-resource/{*rest}'])
  @Public()
  protectedResource(@Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json(this.oauth.protectedResourceMetadata());
  }
}

@Controller('oauth')
export class OAuthController {
  private readonly limiter = new RateLimiter(60, 60_000);

  constructor(private readonly oauth: OAuthService) {}

  @Post('register')
  @Public()
  @SkipCsrf()
  async register(@Body() body: Record<string, unknown>, @Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    try {
      this.oauth.assertEnabled();
      res.status(201).json(await this.oauth.register(body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  }

  /**
   * Browser entry point. Validates the request, then hands over to the SPA consent screen
   * (which sends the user through sign-in first when needed).
   */
  @Get('authorize')
  @Public()
  async authorize(@Query() query: AuthorizeParams & { response_type?: string }, @Res() res: Response) {
    try {
      if (query.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code is supported');
      await this.oauth.validateAuthorize(query);
      const params = new URLSearchParams(query as unknown as Record<string, string>);
      res.redirect(`/oauth/authorize?${params}`);
    } catch (err) {
      if (err instanceof OAuthError) {
        res.status(400).type('text/plain').send(`Authorization request rejected: ${err.description}`);
        return;
      }
      throw err;
    }
  }

  /** Consent screen data. */
  @Get('authorize/info')
  async info(@Query() query: AuthorizeParams, @Res() res: Response) {
    try {
      const { client, scopes } = await this.oauth.validateAuthorize(query);
      res.json({ clientName: client.name, redirectHost: new URL(query.redirect_uri).host, scopes });
    } catch (err) {
      sendError(res, err);
    }
  }

  @Post('authorize/decision')
  async decision(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(oauthDecisionSchema)) body: AuthorizeParams & { approve: boolean },
    @Res() res: Response,
  ) {
    try {
      const { scopes } = await this.oauth.validateAuthorize(body);
      const target = new URL(body.redirect_uri);
      if (body.state) target.searchParams.set('state', body.state);
      target.searchParams.set('iss', this.oauth.issuer);
      if (!body.approve) {
        target.searchParams.set('error', 'access_denied');
      } else {
        target.searchParams.set('code', await this.oauth.issueCode(auth.user.id, body, scopes));
      }
      res.json({ redirectTo: target.href });
    } catch (err) {
      sendError(res, err);
    }
  }

  @Post('token')
  @Public()
  @SkipCsrf()
  @HttpCode(200)
  async token(@Body() body: Record<string, string | undefined>, @Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    try {
      this.oauth.assertEnabled();
      this.limiter.consume(`token:${body?.client_id ?? '?'}`);
      if (body?.grant_type === 'authorization_code') return res.json(await this.oauth.exchangeCode(body));
      if (body?.grant_type === 'refresh_token') return res.json(await this.oauth.refresh(body));
      throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
    } catch (err) {
      sendError(res, err);
    }
  }

  @Post('revoke')
  @Public()
  @SkipCsrf()
  @HttpCode(200)
  async revoke(@Body() body: Record<string, string | undefined>, @Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    await this.oauth.revoke(body?.token);
    res.json({});
  }

  @Get('apps')
  apps(@Auth() auth: AuthContext) {
    return this.oauth.listApps(auth.user.id);
  }

  @Delete('apps/:clientId')
  @HttpCode(204)
  revokeApp(@Auth() auth: AuthContext, @Param('clientId') clientId: string) {
    return this.oauth.revokeApp(auth.user.id, clientId);
  }
}
