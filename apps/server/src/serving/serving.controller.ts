import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/http.js';
import { ServingService } from './serving.service.js';

@Controller('pages')
export class ServingController {
  constructor(private readonly serving: ServingService) {}

  /** Origin-isolation handshake: the pages host bounces through here so the app session can vouch for the viewer. */
  @Get(':slug/grant')
  @Public()
  grant(@Req() req: Request, @Res() res: Response, @Param('slug') slug: string, @Query('return') returnUrl?: string) {
    return this.serving.grant(req, res, slug, returnUrl);
  }
}
