import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { type AppConfig, CONFIG } from '../config/config.js';
import { Public, SkipCsrf } from '../common/http.js';
import { McpTools } from './mcp.tools.js';

/**
 * Streamable-HTTP MCP endpoint at /mcp (outside the /api prefix).
 * Stateless: every POST gets a fresh server bound to the caller, so no session state is kept.
 */
@Controller('mcp')
export class McpController {
  constructor(
    private readonly tools: McpTools,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @All()
  @Public()
  // Cookies are never accepted here (bearer tokens only), so CSRF doesn't apply.
  @SkipCsrf()
  async handle(@Req() req: Request, @Res() res: Response) {
    const auth = req.identity;
    if (!auth || auth.via === 'session') {
      res
        .status(401)
        .setHeader(
          'WWW-Authenticate',
          `Bearer resource_metadata="${this.config.publicUrl}/.well-known/oauth-protected-resource/mcp"`,
        )
        .json({ error: 'unauthorized', error_description: 'Send an API token or OAuth access token as a Bearer token.' });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).setHeader('Allow', 'POST').json({ error: 'method_not_allowed', error_description: 'This server is stateless; use POST.' });
      return;
    }

    const server = this.tools.createServer(auth);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }
}
