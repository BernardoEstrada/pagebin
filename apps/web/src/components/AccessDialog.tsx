import { Badge, Button, Modal, useToast } from '@bernardoestrada/design-system';
import { Folder, Hash, Mail, Trash2 } from '@bernardoestrada/design-system/icons';
import type { GrantView, InheritedGrantView, ResourceType, Role, UserSummary } from '@pagebin/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { api, errorText } from '../lib/api';
import { keys, searchUsers, useRefreshLists } from '../lib/queries';
import { Avatar } from './Layout';

/**
 * Manage who can see or edit a page, folder or tag. One component for all three resource types.
 * For pages it also lists access inherited from the page's folders and tags (read-only).
 */
export function AccessDialog({
  open,
  onClose,
  resourceType,
  resourceId,
  resourceName,
  pageSlug,
}: {
  open: boolean;
  onClose: () => void;
  resourceType: ResourceType;
  resourceId: string;
  resourceName: string;
  pageSlug?: string;
}) {
  const qc = useQueryClient();
  const refreshLists = useRefreshLists();
  const { toast } = useToast();
  const listKey = ['grants', resourceType, resourceId];

  const direct = useQuery({
    queryKey: listKey,
    queryFn: () => api<GrantView[]>('/grants', { query: { resourceType, resourceId } }),
    enabled: open,
  });
  const inherited = useQuery({
    queryKey: pageSlug ? keys.access(pageSlug) : ['noop'],
    queryFn: () => api<{ inherited: InheritedGrantView[] }>(`/pages/${pageSlug}/access`),
    enabled: open && !!pageSlug,
  });

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: listKey });
    if (pageSlug) await qc.invalidateQueries({ queryKey: keys.access(pageSlug) });
    await refreshLists();
  };

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refresh();
    } catch (err) {
      toast({ variant: 'error', message: errorText(err) });
    }
  };

  const noun = resourceType === 'page' ? 'page' : resourceType === 'folder' ? 'folder (and everything inside it)' : 'tag (every page with it)';

  return (
    <Modal open={open} onClose={onClose} title={`Share “${resourceName}”`} className="max-w-xl">
      <div className="flex flex-col gap-5">
        <p className="text-sm opacity-70">
          People you add here can see this {noun}. Owners can also edit it and manage access.
        </p>
        <AddPerson
          onAdd={(who, role) =>
            run(() => api('/grants', { body: { resourceType, resourceId, role, ...(who.kind === 'user' ? { userId: who.id } : { email: who.email }) } }))
          }
        />

        <section>
          <h4 className="mb-2 text-sm font-semibold">People with access</h4>
          {direct.isLoading && <p className="text-sm opacity-60">Loading…</p>}
          {direct.error && <p className="text-sm text-error">{errorText(direct.error)}</p>}
          <ul className="flex flex-col divide-y divide-base-300">
            {direct.data?.map((g) => (
              <li key={g.id} className="flex items-center gap-3 py-2">
                {g.user ? <Avatar name={g.user.displayName} /> : <Mail className="size-8 rounded-full bg-base-200 p-2" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{g.user?.displayName ?? g.pendingEmail}</div>
                  <div className="truncate text-xs opacity-60">{g.user ? `@${g.user.username}` : 'Invited — gets access once their account exists'}</div>
                </div>
                <select
                  className="select select-sm w-28"
                  value={g.role}
                  aria-label="Role"
                  onChange={(e) => void run(() => api(`/grants/${g.id}`, { method: 'PATCH', body: { role: e.target.value } }))}
                >
                  <option value="viewer">Viewer</option>
                  <option value="owner">Owner</option>
                </select>
                <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label="Remove" onClick={() => void run(() => api(`/grants/${g.id}`, { method: 'DELETE' }))}>
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </section>

        {pageSlug && !!inherited.data?.inherited.length && (
          <section>
            <h4 className="mb-2 text-sm font-semibold">Inherited access</h4>
            <ul className="flex flex-col divide-y divide-base-300">
              {inherited.data.inherited.map((g, i) => (
                <li key={`${g.user.id}-${g.via.id}-${i}`} className="flex items-center gap-3 py-2">
                  <Avatar name={g.user.displayName} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{g.user.displayName}</div>
                    <div className="flex items-center gap-1 text-xs opacity-60">
                      via {g.via.type === 'folder' ? <Folder className="size-3" /> : <Hash className="size-3" />} {g.via.name}
                    </div>
                  </div>
                  <Badge variant={g.role === 'owner' ? 'primary' : 'ghost'} size="sm">
                    {g.role === 'owner' ? 'Owner' : 'Viewer'}
                  </Badge>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs opacity-60">Change these from the folder or tag. Removing someone there removes this access too.</p>
          </section>
        )}
      </div>
    </Modal>
  );
}

type Who = { kind: 'user'; id: string; label: string } | { kind: 'email'; email: string; label: string };

function AddPerson({ onAdd }: { onAdd: (who: Who, role: Role) => Promise<void> }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<UserSummary[]>([]);
  const [role, setRole] = useState<Role>('viewer');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      searchUsers(term).then(setResults, () => setResults([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q.trim());
  const add = async (who: Who) => {
    setBusy(true);
    try {
      await onAdd(who, role);
      setQ('');
      setResults([]);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (results[0]) void add({ kind: 'user', id: results[0].id, label: results[0].displayName });
    else if (isEmail) void add({ kind: 'email', email: q.trim(), label: q.trim() });
  };

  return (
    <form onSubmit={submit} className="relative flex flex-col gap-2 sm:flex-row">
      <div className="relative flex-1">
        <input
          className="input w-full"
          placeholder="Name, username or email"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Person to add"
          autoComplete="off"
        />
        {(results.length > 0 || isEmail) && (
          <ul className="menu absolute z-20 mt-1 w-full rounded-box border border-base-300 bg-base-100 p-1 shadow-lg">
            {results.map((u) => (
              <li key={u.id}>
                <button type="button" onClick={() => void add({ kind: 'user', id: u.id, label: u.displayName })}>
                  <Avatar name={u.displayName} size="xs" />
                  <span className="truncate">{u.displayName}</span>
                  <span className="text-xs opacity-60">@{u.username}</span>
                </button>
              </li>
            ))}
            {isEmail && !results.length && (
              <li>
                <button type="button" onClick={() => void add({ kind: 'email', email: q.trim(), label: q.trim() })}>
                  <Mail className="size-4" />
                  Invite {q.trim()}
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
      <select className="select w-full sm:w-28" value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role for new person">
        <option value="viewer">Viewer</option>
        <option value="owner">Owner</option>
      </select>
      <Button type="submit" loading={busy} disabled={!results.length && !isEmail}>
        Add
      </Button>
    </form>
  );
}
