import { Hash } from '@bernardoestrada/design-system/icons';
import { DynamicIcon, type IconName } from '@bernardoestrada/design-system/icons/dynamic';
import type { TagSummary } from '@pagebin/shared';
import type { ComponentProps } from 'react';
import { Link } from 'react-router';

type TagLook = Pick<TagSummary, 'icon' | 'color'>;

/** A tag's icon in its color. Tags without an icon (or with an unknown name) show "#". */
export function TagIcon({ tag, className = 'size-4' }: { tag: TagLook; className?: string }) {
  const style = tag.color ? { color: tag.color } : undefined;
  const fallback = () => <Hash className={className} style={style} aria-hidden />;
  if (!tag.icon) return fallback();
  return (
    <DynamicIcon
      name={tag.icon as IconName}
      className={className}
      style={style}
      fallback={fallback}
      aria-hidden
    />
  );
}

/** Outline badge with the tag's icon and color. Links to the tag's page unless `as="span"`. */
export function TagBadge({
  tag,
  size = 'sm',
  as = 'link',
  className = '',
  ...rest
}: { tag: TagSummary; size?: 'sm' | 'md'; as?: 'link' | 'span'; className?: string } & Omit<
  ComponentProps<'span'>,
  'children'
>) {
  const classes = `badge ${size === 'sm' ? 'badge-sm' : ''} badge-outline gap-1 ${className}`;
  const style = tag.color ? { borderColor: tag.color, color: tag.color } : undefined;
  const content = (
    <>
      <TagIcon tag={tag} className={size === 'sm' ? 'size-3' : 'size-3.5'} />
      <span className="truncate">{tag.name}</span>
    </>
  );
  if (as === 'span')
    return (
      <span className={classes} style={style} {...rest}>
        {content}
      </span>
    );
  return (
    <Link to={`/tags/${tag.id}`} className={classes} style={style}>
      {content}
    </Link>
  );
}
