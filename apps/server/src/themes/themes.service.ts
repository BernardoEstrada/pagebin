import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThemeFamily } from '@pagebin/shared';
import { type AppConfig, CONFIG } from '../config/config.js';

/**
 * Page themes come from @bernardoestrada/design-system. The web build writes
 * `_theme/pagebin.css`, `_theme/theme.js` and `_theme/themes.json` (see apps/web/scripts/build-page-theme.mjs);
 * this service reads the manifest so the API, MCP tools and HTML injection agree on what exists.
 */
@Injectable()
export class ThemesService {
  private readonly logger = new Logger(ThemesService.name);
  readonly families: ThemeFamily[];

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    this.families = this.load();
  }

  private load(): ThemeFamily[] {
    const file = join(this.config.clientDir, '_theme', 'themes.json');
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { families: ThemeFamily[] };
      return data.families;
    } catch {
      this.logger.warn(`No theme manifest at ${file}; page themes are unavailable until the web app is built.`);
      return [];
    }
  }

  has(id: string): boolean {
    return this.families.some((f) => f.id === id);
  }

  /** Resolves a page's theme setting ("default" → the instance default) to a family id, or null. */
  resolve(theme: string | null): string | null {
    if (!theme) return null;
    const id = theme === 'default' ? this.config.defaultTheme : theme;
    return this.has(id) ? id : null;
  }

  /** Base URL for theme assets as seen from a page. */
  assetBase(): string {
    return this.config.isolation === 'origin' && this.config.pagesUrl ? `${this.config.pagesUrl}/_theme` : '/_theme';
  }

  usageSnippet(family: string): string {
    const base = this.assetBase();
    return `<link rel="stylesheet" href="${base}/pagebin.css">\n<script src="${base}/theme.js" data-family="${family}"></script>`;
  }
}
