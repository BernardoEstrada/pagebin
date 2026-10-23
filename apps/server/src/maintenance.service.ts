import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AuthService } from './auth/auth.service.js';
import { PagesService } from './pages/pages.service.js';

const HOUR = 3_600_000;

/** Hourly housekeeping: expired sessions/codes/tokens and unreferenced blobs. */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MaintenanceService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly auth: AuthService,
    private readonly pages: PagesService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.run(), HOUR);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  async run() {
    try {
      await this.auth.purgeExpired();
      this.pages.collectGarbage();
    } catch (err) {
      this.logger.error(`Housekeeping failed: ${(err as Error).message}`);
    }
  }
}
