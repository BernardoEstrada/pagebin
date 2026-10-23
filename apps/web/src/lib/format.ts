import type { MetaInfo, PageSummary } from '@pagebin/shared';

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function timeAgo(iso: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString();
}

/**
 * Where to load a page inside the app (thumbnails, previews). In sandbox mode pages live on this host,
 * so a relative URL keeps the session cookie; in origin mode they live on PAGES_URL.
 */
export function framePageUrl(meta: MetaInfo | undefined, page: Pick<PageSummary, 'slug' | 'url'>): string {
  return meta?.isolation === 'origin' ? page.url : `/${page.slug}/`;
}

export const visibilityLabel: Record<PageSummary['visibility'], string> = {
  public: 'Public',
  unlisted: 'Unlisted',
  private: 'Private',
  password: 'Password',
};

export const visibilityHelp: Record<PageSummary['visibility'], string> = {
  public: 'Anyone can open it, and it appears in the public feed.',
  unlisted: 'Anyone with the link can open it. Only people with access see it in their feed.',
  private: 'Only owners and viewers can open it.',
  password: 'Anyone with the link and the password. Owners and viewers skip the password.',
};

/** Post-login destination: same-site paths, or a page on the pages host. */
export function safeNext(next: string | null, meta: MetaInfo | undefined): string {
  if (!next) return '/';
  if (next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')) return next;
  if (meta?.pagesUrl && next.startsWith(`${meta.pagesUrl}/`)) return next;
  return '/';
}
