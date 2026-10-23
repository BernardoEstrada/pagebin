import { ChevronRight, Folder, FolderOpen, Hash, Layers, Pin, Plus, Share2, UserRound } from '@bernardoestrada/design-system';
import type { FolderNode, TagNode } from '@pagebin/shared';
import { useMemo, useState } from 'react';
import { Link, NavLink, useLocation, useParams, useSearchParams } from 'react-router';
import { useFolders, useMe, useMeta, useTags } from '../lib/queries';
import { FolderDialog, TagDialog } from './OrganizeDialogs';

export function Sidebar() {
  const meta = useMeta();
  const me = useMe();
  const signedIn = !!me.data;
  const [params] = useSearchParams();
  const location = useLocation();
  const scope = location.pathname === '/' ? (params.get('scope') ?? 'all') : null;

  const scopes = [
    { id: 'all', label: signedIn ? 'All pages' : 'Public pages', icon: Layers },
    ...(signedIn
      ? [
          { id: 'mine', label: 'Mine', icon: UserRound },
          { id: 'shared', label: 'Shared with me', icon: Share2 },
          { id: 'pinned', label: 'Pinned', icon: Pin },
        ]
      : []),
  ];

  return (
    <aside className="flex min-h-full w-72 flex-col gap-4 border-r border-base-300 bg-base-100 p-4">
      <Link to="/" className="flex items-center gap-2 px-2 text-xl font-bold tracking-tight">
        <img src="/_app/favicon.svg" alt="" className="size-7" />
        {meta.data?.serviceName}
      </Link>
      <ul className="menu w-full p-0">
        {scopes.map(({ id, label, icon: Icon }) => (
          <li key={id}>
            <Link to={id === 'all' ? '/' : `/?scope=${id}`} className={scope === id ? 'menu-active' : undefined}>
              <Icon className="size-4" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
      <FolderSection canCreate={signedIn} />
      <TagSection canCreate={signedIn} />
      <div className="mt-auto px-2 text-xs opacity-50">{meta.data?.version !== 'dev' ? `v${meta.data?.version}` : 'dev build'}</div>
    </aside>
  );
}

function SectionHeader({ title, onAdd }: { title: string; onAdd?: () => void }) {
  return (
    <div className="flex items-center justify-between px-2">
      <h2 className="text-xs font-semibold uppercase tracking-wider opacity-60">{title}</h2>
      {onAdd && (
        <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`New ${title.toLowerCase().replace(/s$/, '')}`} onClick={onAdd}>
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  );
}

interface TreeNode extends FolderNode {
  children: TreeNode[];
}

function buildTree(folders: FolderNode[]): TreeNode[] {
  const byId = new Map<string, TreeNode>(folders.map((f) => [f.id, { ...f, children: [] }]));
  const roots: TreeNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function FolderSection({ canCreate }: { canCreate: boolean }) {
  const folders = useFolders();
  const [creating, setCreating] = useState(false);
  const tree = useMemo(() => buildTree(folders.data ?? []), [folders.data]);
  if (!tree.length && !canCreate) return null;
  return (
    <section className="flex flex-col gap-1">
      <SectionHeader title="Folders" onAdd={canCreate ? () => setCreating(true) : undefined} />
      {tree.length ? (
        <ul className="menu w-full p-0">
          {tree.map((n) => (
            <FolderItem key={n.id} node={n} />
          ))}
        </ul>
      ) : (
        <p className="px-2 text-sm opacity-60">No folders yet.</p>
      )}
      <FolderDialog open={creating} onClose={() => setCreating(false)} parentId={null} />
    </section>
  );
}

function FolderItem({ node }: { node: TreeNode }) {
  const { folderId } = useParams();
  const [open, setOpen] = useState(true);
  const active = folderId === node.id;
  const Icon = active ? FolderOpen : Folder;
  return (
    <li>
      <div className={`flex items-center gap-1 pr-1 ${active ? 'menu-active' : ''}`}>
        {node.children.length ? (
          <button type="button" className="btn btn-ghost btn-xs btn-square -ml-1" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => setOpen(!open)}>
            <ChevronRight className={`size-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
        ) : (
          <span className="w-5" />
        )}
        <NavLink to={`/folders/${node.id}`} className="flex min-w-0 flex-1 items-center gap-2">
          <Icon className="size-4 shrink-0" />
          <span className="truncate">{node.name}</span>
        </NavLink>
      </div>
      {open && node.children.length > 0 && (
        <ul>
          {node.children.map((c) => (
            <FolderItem key={c.id} node={c} />
          ))}
        </ul>
      )}
    </li>
  );
}

function TagSection({ canCreate }: { canCreate: boolean }) {
  const tags = useTags();
  const [creating, setCreating] = useState(false);
  const list: TagNode[] = tags.data ?? [];
  if (!list.length && !canCreate) return null;
  return (
    <section className="flex flex-col gap-1">
      <SectionHeader title="Tags" onAdd={canCreate ? () => setCreating(true) : undefined} />
      {list.length ? (
        <ul className="menu w-full p-0">
          {list.map((t) => (
            <li key={t.id}>
              <NavLink to={`/tags/${t.id}`} className={({ isActive }) => (isActive ? 'menu-active' : undefined)}>
                <Hash className="size-4" style={t.color ? { color: t.color } : undefined} />
                <span className="truncate">{t.name}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 text-sm opacity-60">No tags yet.</p>
      )}
      <TagDialog open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}
