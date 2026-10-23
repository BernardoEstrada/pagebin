import {
  Badge,
  Copy,
  Dropdown,
  ExternalLink,
  Globe,
  Link2,
  Lock,
  KeyRound,
  Pin,
  PinOff,
  Settings2,
  useToast,
} from '@bernardoestrada/design-system';
import type { PageSummary, Visibility } from '@pagebin/shared';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { errorText } from '../lib/api';
import { framePageUrl, timeAgo, visibilityLabel } from '../lib/format';
import { useMe, useMeta, usePin } from '../lib/queries';
import { Avatar } from './Layout';

const visibilityIcon: Record<Visibility, typeof Globe> = { public: Globe, unlisted: Link2, private: Lock, password: KeyRound };

export function VisibilityBadge({ visibility }: { visibility: Visibility }) {
  const Icon = visibilityIcon[visibility];
  return (
    <Badge variant={visibility === 'public' ? 'success' : visibility === 'private' ? 'neutral' : 'ghost'} size="sm" className="gap-1">
      <Icon className="size-3" aria-hidden />
      {visibilityLabel[visibility]}
    </Badge>
  );
}

/** Live, scaled-down rendering of the page. Mounted only when scrolled into view. */
export function Thumbnail({ src, title }: { src: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [scale, setScale] = useState(0.25);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => entry?.isIntersecting && setVisible(true), { rootMargin: '200px' });
    io.observe(el);
    const ro = new ResizeObserver(([entry]) => entry && setScale(entry.contentRect.width / 1280));
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);

  return (
    <div ref={box} className="relative aspect-[16/10] overflow-hidden bg-base-200" aria-hidden>
      {visible && (
        <iframe
          src={src}
          title={`Preview of ${title}`}
          className="thumb-frame absolute left-0 top-0"
          style={{ transform: `scale(${scale})` }}
          sandbox="allow-scripts"
          loading="lazy"
          tabIndex={-1}
          referrerPolicy="no-referrer"
        />
      )}
    </div>
  );
}

export function PageCard({ page }: { page: PageSummary }) {
  const meta = useMeta();
  const me = useMe();
  const pin = usePin();
  const navigate = useNavigate();
  const { toast } = useToast();
  const signedIn = !!me.data;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(page.url);
      toast({ variant: 'success', message: 'Link copied.' });
    } catch {
      toast({ variant: 'warning', message: page.url });
    }
  };
  const setPin = (scope: 'me' | 'everyone', pinned: boolean) =>
    pin.mutate(
      { slug: page.slug, scope, pinned },
      { onError: (err) => toast({ variant: 'error', message: errorText(err) }) },
    );

  return (
    <article className="card overflow-hidden border border-base-300 bg-base-100 shadow-sm transition hover:shadow-md">
      <Link to={`/manage/${page.slug}`} className="block" aria-label={`Open details for ${page.title}`}>
        <Thumbnail src={framePageUrl(meta.data, page)} title={page.title} />
      </Link>
      <div className="flex flex-col gap-2 p-4">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Link to={`/manage/${page.slug}`} className="line-clamp-1 font-semibold hover:underline">
              {page.title}
            </Link>
            <div className="truncate font-mono text-xs opacity-60">/{page.slug}/</div>
          </div>
          {(page.pinned.everyone || page.pinned.me) && (
            <Pin className={`mt-1 size-4 shrink-0 ${page.pinned.everyone ? 'text-primary' : 'opacity-60'}`} aria-label={page.pinned.everyone ? 'Pinned for everyone' : 'Pinned for you'} />
          )}
          <Dropdown
            align="end"
            triggerVariant="ghost"
            className="-mr-2 -mt-1 [&>button]:btn-sm [&>button]:btn-square"
            trigger={<span aria-label="Page actions">⋯</span>}
            items={[
              { label: 'Open page', icon: <ExternalLink className="size-4" />, onSelect: () => window.open(page.url, '_blank', 'noopener') },
              { label: 'Copy link', icon: <Copy className="size-4" />, onSelect: () => void copy() },
              { label: 'Details', icon: <Settings2 className="size-4" />, onSelect: () => navigate(`/manage/${page.slug}`) },
              ...(signedIn
                ? [
                    page.pinned.me
                      ? { label: 'Unpin for me', icon: <PinOff className="size-4" />, onSelect: () => setPin('me', false) }
                      : { label: 'Pin for me', icon: <Pin className="size-4" />, onSelect: () => setPin('me', true) },
                    page.pinned.everyone
                      ? { label: 'Unpin for everyone', icon: <PinOff className="size-4" />, onSelect: () => setPin('everyone', false) }
                      : { label: 'Pin for everyone', icon: <Pin className="size-4" />, onSelect: () => setPin('everyone', true) },
                  ]
                : []),
            ]}
          />
        </div>
        {page.description && <p className="line-clamp-2 text-sm opacity-75">{page.description}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          <VisibilityBadge visibility={page.visibility} />
          {page.tags.map((t) => (
            <Link key={t.id} to={`/tags/${t.id}`} className="badge badge-sm badge-outline gap-1" style={t.color ? { borderColor: t.color, color: t.color } : undefined}>
              #{t.name}
            </Link>
          ))}
        </div>
        <div className="mt-1 flex items-center justify-between text-xs opacity-60">
          <div className="flex -space-x-2">
            {page.owners.slice(0, 3).map((o) => (
              <Avatar key={o.id} name={o.displayName} size="xs" />
            ))}
          </div>
          <span>Updated {timeAgo(page.updatedAt)}</span>
        </div>
      </div>
    </article>
  );
}
