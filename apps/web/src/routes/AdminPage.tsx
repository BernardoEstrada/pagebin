import {
  Alert,
  Badge,
  Button,
  Dropdown,
  Input,
  Modal,
  Select,
  Tabs,
  useToast,
} from '@bernardoestrada/design-system';
import { Copy } from '@bernardoestrada/design-system/icons';
import type { AdminUser, TempPasswordResult, UserRole } from '@pagebin/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ConfirmModal } from '../components/ConfirmModal';
import { api, errorText } from '../lib/api';
import { timeAgo } from '../lib/format';
import { keys, useMe, useUsers } from '../lib/queries';

export function AdminPage() {
  const { tab = 'users' } = useParams();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">Admin</h1>
      <Tabs
        value={tab}
        onChange={(id) => navigate(`/admin/${id}`, { replace: true })}
        items={[
          { id: 'users', label: 'Users', content: <UsersTab /> },
          { id: 'system', label: 'System', content: <SystemTab /> },
        ]}
      />
    </div>
  );
}

function UsersTab() {
  const users = useUsers();
  const me = useMe();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [creating, setCreating] = useState(false);
  const [temp, setTemp] = useState<TempPasswordResult | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: keys.users });
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refresh();
    } catch (err) {
      toast({ variant: 'error', message: errorText(err) });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm opacity-70">New accounts get a temporary password. Share it with the person — they choose their own when they first sign in.</p>
        <Button size="sm" onClick={() => setCreating(true)}>
          Add user
        </Button>
      </div>
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table">
          <thead>
            <tr>
              <th>User</th>
              <th className="hidden md:table-cell">Email</th>
              <th>Role</th>
              <th className="hidden sm:table-cell">Last sign-in</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id} className={u.status === 'disabled' ? 'opacity-50' : undefined}>
                <td>
                  <div className="font-medium">{u.displayName}</div>
                  <div className="text-xs opacity-60">
                    @{u.username}
                    {u.authSource === 'oidc' && ' · SSO'}
                    {u.mustChangePassword && ' · temporary password'}
                  </div>
                </td>
                <td className="hidden text-sm md:table-cell">{u.email ?? '—'}</td>
                <td>
                  <div className="flex gap-1">
                    <Badge size="sm" variant={u.role === 'admin' ? 'primary' : 'ghost'}>
                      {u.role}
                    </Badge>
                    {u.status === 'disabled' && (
                      <Badge size="sm" variant="warning">
                        disabled
                      </Badge>
                    )}
                  </div>
                </td>
                <td className="hidden text-sm sm:table-cell">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
                <td className="text-right">
                  {u.id !== me.data?.id && (
                    <Dropdown
                      align="end"
                      triggerVariant="ghost"
                      className="[&>button]:btn-sm"
                      trigger={<span aria-label={`Actions for ${u.username}`}>⋯</span>}
                      items={[
                        {
                          label: 'Reset password',
                          onSelect: () => void run(async () => setTemp(await api<TempPasswordResult>(`/users/${u.id}/reset-password`, { method: 'POST' }))),
                        },
                        {
                          label: u.role === 'admin' ? 'Make member' : 'Make admin',
                          onSelect: () => void run(() => api(`/users/${u.id}`, { method: 'PATCH', body: { role: u.role === 'admin' ? 'member' : 'admin' } })),
                        },
                        {
                          label: u.status === 'active' ? 'Disable' : 'Enable',
                          onSelect: () => void run(() => api(`/users/${u.id}`, { method: 'PATCH', body: { status: u.status === 'active' ? 'disabled' : 'active' } })),
                        },
                        { label: 'Delete', onSelect: () => setDeleting(u) },
                      ]}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CreateUserModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(r) => {
          setCreating(false);
          setTemp(r);
          void refresh();
        }}
      />
      <Modal open={!!temp} onClose={() => setTemp(null)} title={`Temporary password for @${temp?.user.username}`} persistent>
        <p className="mb-3 text-sm">Send this to them. It's shown only once; they'll pick their own password after signing in.</p>
        <div className="join w-full">
          <input className="input join-item w-full font-mono" readOnly value={temp?.temporaryPassword ?? ''} onFocus={(e) => e.target.select()} />
          <Button
            className="join-item"
            onClick={() => {
              void navigator.clipboard.writeText(temp?.temporaryPassword ?? '');
              toast({ variant: 'success', message: 'Copied.' });
            }}
          >
            <Copy className="size-4" />
          </Button>
        </div>
        <div className="modal-action">
          <Button onClick={() => setTemp(null)}>Done</Button>
        </div>
      </Modal>
      <ConfirmModal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete @${deleting?.username}?`}
        confirmLabel="Delete user"
        danger
        onConfirm={async () => {
          await api(`/users/${deleting?.id}`, { method: 'DELETE' });
          await refresh();
        }}
      >
        Pages, folders and tags they were the only owner of are transferred to you.
      </ConfirmModal>
    </div>
  );
}

function CreateUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (r: TempPasswordResult) => void }) {
  const [form, setForm] = useState({ username: '', displayName: '', email: '', role: 'member' as UserRole });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<TempPasswordResult>('/users', { body: { ...form, email: form.email || undefined, displayName: form.displayName || undefined } });
      setForm({ username: '', displayName: '', email: '', role: 'member' });
      onCreated(r);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Add user">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
        <Input label="Username" value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} required className="w-full" />
        <Input label="Display name" value={form.displayName} onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))} className="w-full" />
        <Input
          label="Email (optional)"
          type="email"
          value={form.email}
          onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
          hint="Pages already shared with this email are given to them."
          className="w-full"
        />
        <Select
          label="Role"
          value={form.role}
          onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}
          className="w-full"
          options={[
            { value: 'member', label: 'Member' },
            { value: 'admin', label: 'Admin — can manage users and see every page' },
          ]}
        />
        {error && <Alert variant="error">{error}</Alert>}
        <div className="modal-action">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Create
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function SystemTab() {
  const system = useQuery({ queryKey: ['system'], queryFn: () => api<{ config: unknown; node: string; uptimeSeconds: number }>('/admin/system') });
  if (system.error) return <Alert variant="error">{errorText(system.error)}</Alert>;
  if (!system.data) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm opacity-70">
        Node {system.data.node} · up {Math.round(system.data.uptimeSeconds / 60)} min. Effective configuration (secrets hidden):
      </p>
      <pre className="overflow-x-auto rounded-box border border-base-300 bg-base-100 p-4 text-xs">{JSON.stringify(system.data.config, null, 2)}</pre>
    </div>
  );
}
