import { Alert, Button, Loading, Select } from '@bernardoestrada/design-system';
import {
  ChevronRight,
  Folder,
  FolderPlus,
  Hash,
  Pencil,
  Plus,
  Trash2,
  Users,
} from '@bernardoestrada/design-system/icons';
import type { FeedScope, FeedSort, FolderNode, TagNode } from '@pagebin/shared';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { AccessDialog } from '../components/AccessDialog';
import { ConfirmModal } from '../components/ConfirmModal';
import { FolderDialog, TagDialog } from '../components/OrganizeDialogs';
import { PageCard } from '../components/PageCard';
import { api, errorText } from '../lib/api';
import { useFeed, useFolders, useMe, useRefreshLists, useTags } from '../lib/queries';
import { TagIcon } from '../components/TagIcon';

const scopeTitles: Record<FeedScope, string> = { all: 'All pages', mine: 'My pages', shared: 'Shared with me', pinned: 'Pinned' };

export function FeedPage() {
  const { folderId, tagId } = useParams();
  const [params, setParams] = useSearchParams();
  const me = useMe();
  const folders = useFolders();
  const tags = useTags();
  const scope = (params.get('scope') as FeedScope | null) ?? 'all';
  const sort = (params.get('sort') as FeedSort | null) ?? 'updated';
  const q = params.get('q') ?? undefined;

  const feed = useFeed({ scope: folderId || tagId ? 'all' : scope, q, folderId, tagIds: tagId ? [tagId] : undefined, sort });
  const folder = folders.data?.find((f) => f.id === folderId);
  const tag = tags.data?.find((t) => t.id === tagId);
  const signedIn = !!me.data;

  const setParam = (key: string, value: string | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    });

  const title = folder ? folder.name : tag ? tag.name : signedIn ? scopeTitles[scope] : 'Public pages';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          {folder && <Breadcrumbs folder={folder} all={folders.data ?? []} />}
          <h1 className="flex items-center gap-2 truncate text-2xl font-bold">
            {folder && <Folder className="size-6 opacity-60" />}
            {tag && <TagIcon tag={tag} className="size-6" />}
            {title}
          </h1>
          {q && (
            <p className="mt-1 text-sm opacity-70">
              Results for “{q}” ·{' '}
              <button type="button" className="link" onClick={() => setParam('q', null)}>
                clear
              </button>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {folder?.role === 'owner' && <FolderActions folder={folder} />}
          {tag?.role === 'owner' && <TagActions tag={tag} />}
          <Select
            size="sm"
            aria-label="Sort"
            value={sort}
            onChange={(e) => setParam('sort', e.target.value)}
            options={[
              { value: 'updated', label: 'Recently updated' },
              { value: 'created', label: 'Newest' },
              { value: 'title', label: 'Title' },
            ]}
          />
        </div>
      </div>

      {feed.error && <Alert variant="error">{errorText(feed.error)}</Alert>}
      {feed.isLoading && (
        <div className="grid place-items-center py-20">
          <Loading size="lg" />
        </div>
      )}
      {feed.data && feed.data.pages.length === 0 && <EmptyState signedIn={signedIn} filtered={!!(q || folderId || tagId || scope !== 'all')} />}
      {feed.data && feed.data.pages.length > 0 && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {feed.data.pages.map((p) => (
              <PageCard key={p.id} page={p} />
            ))}
          </div>
          {feed.data.total > feed.data.pages.length && (
            <p className="text-center text-sm opacity-60">
              Showing {feed.data.pages.length} of {feed.data.total}. Narrow it down with search, folders or tags.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Breadcrumbs({ folder, all }: { folder: FolderNode; all: FolderNode[] }) {
  const chain = useMemo(() => {
    const byId = new Map(all.map((f) => [f.id, f]));
    const out: FolderNode[] = [];
    let cur = folder.parentId ? byId.get(folder.parentId) : undefined;
    while (cur) {
      out.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return out;
  }, [folder, all]);
  if (!chain.length) return null;
  return (
    <nav className="mb-1 flex flex-wrap items-center gap-1 text-sm opacity-70" aria-label="Breadcrumb">
      {chain.map((f) => (
        <span key={f.id} className="flex items-center gap-1">
          <Link to={`/folders/${f.id}`} className="hover:underline">
            {f.name}
          </Link>
          <ChevronRight className="size-3.5" />
        </span>
      ))}
    </nav>
  );
}

function FolderActions({ folder }: { folder: FolderNode }) {
  const [dialog, setDialog] = useState<'sub' | 'edit' | 'access' | 'delete' | null>(null);
  const refresh = useRefreshLists();
  const navigate = useNavigate();
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setDialog('sub')}>
        <FolderPlus className="size-4" /> Subfolder
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDialog('edit')}>
        <Pencil className="size-4" /> Edit
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDialog('access')}>
        <Users className="size-4" /> Share
      </Button>
      <Button size="sm" variant="ghost" aria-label="Delete folder" onClick={() => setDialog('delete')}>
        <Trash2 className="size-4" />
      </Button>
      <FolderDialog open={dialog === 'sub'} onClose={() => setDialog(null)} parentId={folder.id} />
      <FolderDialog open={dialog === 'edit'} onClose={() => setDialog(null)} folder={folder} />
      <AccessDialog open={dialog === 'access'} onClose={() => setDialog(null)} resourceType="folder" resourceId={folder.id} resourceName={folder.name} />
      <ConfirmModal
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title={`Delete “${folder.name}”?`}
        confirmLabel="Delete folder"
        danger
        onConfirm={async () => {
          await api(`/folders/${folder.id}`, { method: 'DELETE' });
          await refresh();
          navigate(folder.parentId ? `/folders/${folder.parentId}` : '/');
        }}
      >
        Its pages and subfolders move up one level — nothing else is deleted. People who could only see those pages through this folder lose access.
      </ConfirmModal>
    </>
  );
}

function TagActions({ tag }: { tag: TagNode }) {
  const [dialog, setDialog] = useState<'edit' | 'access' | 'delete' | null>(null);
  const refresh = useRefreshLists();
  const navigate = useNavigate();
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setDialog('edit')}>
        <Pencil className="size-4" /> Edit
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDialog('access')}>
        <Users className="size-4" /> Share
      </Button>
      <Button size="sm" variant="ghost" aria-label="Delete tag" onClick={() => setDialog('delete')}>
        <Trash2 className="size-4" />
      </Button>
      <TagDialog open={dialog === 'edit'} onClose={() => setDialog(null)} tag={tag} />
      <AccessDialog open={dialog === 'access'} onClose={() => setDialog(null)} resourceType="tag" resourceId={tag.id} resourceName={`#${tag.name}`} />
      <ConfirmModal
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title={`Delete #${tag.name}?`}
        confirmLabel="Delete tag"
        danger
        onConfirm={async () => {
          await api(`/tags/${tag.id}`, { method: 'DELETE' });
          await refresh();
          navigate('/');
        }}
      >
        The tag is removed from every page. People who could only see those pages through this tag lose access.
      </ConfirmModal>
    </>
  );
}

function EmptyState({ signedIn, filtered }: { signedIn: boolean; filtered: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-box border border-dashed border-base-300 bg-base-100 px-6 py-16 text-center">
      <Hash className="size-10 opacity-30" />
      <h2 className="text-lg font-semibold">{filtered ? 'Nothing here' : 'No pages yet'}</h2>
      <p className="max-w-sm text-sm opacity-70">
        {filtered
          ? 'No pages match. Try another search, folder or tag.'
          : signedIn
            ? 'Publish your first page: paste HTML, upload files or a zip, or write Markdown.'
            : 'Nothing has been shared publicly yet. Sign in to see pages shared with you.'}
      </p>
      {signedIn && !filtered && (
        <Link to="/new" className="btn btn-primary btn-sm">
          <Plus className="size-4" /> New page
        </Link>
      )}
    </div>
  );
}
