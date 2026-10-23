import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { MetaInfo } from '@pagebin/shared';
import { type AppConfig, CONFIG } from '../config/config.js';
import { Public } from '../common/http.js';
import { DATABASE, type Database } from '../db/database.js';
import { ThemesService } from '../themes/themes.service.js';
import { UsersService } from '../users/users.service.js';
import { APP_VERSION } from '../version.js';

@Controller()
export class MetaController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE) private readonly database: Database,
    private readonly users: UsersService,
    private readonly themes: ThemesService,
  ) {}

  /** Public instance info the web app needs before sign-in. */
  @Get('meta')
  @Public()
  async meta(): Promise<MetaInfo> {
    return {
      serviceName: this.config.serviceName,
      version: APP_VERSION,
      publicUrl: this.config.publicUrl,
      pagesUrl: this.config.pagesUrl,
      isolation: this.config.isolation,
      passwordLogin: this.config.passwordLogin,
      oidc: { enabled: !!this.config.oidc, label: this.config.oidc?.buttonLabel ?? 'SSO' },
      setupRequired: (await this.users.count()) === 0,
      limits: { maxPageSizeMb: this.config.limits.maxPageSizeMb, maxFilesPerPage: this.config.limits.maxFiles },
      defaultTheme: this.config.defaultTheme,
      sharedViaBanner: this.config.sharedViaBanner,
    };
  }

  @Get('themes')
  @Public()
  themesList() {
    return { families: this.themes.families, default: this.config.defaultTheme, snippet: this.themes.usageSnippet('<family>') };
  }

  @Get('health')
  @Public()
  async health() {
    try {
      await this.database.ping();
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'unreachable' });
    }
    return { status: 'ok', version: APP_VERSION };
  }
}
