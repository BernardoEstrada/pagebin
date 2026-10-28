import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Input,
  Modal,
  Select,
  Tabs,
  useToast,
} from '@bernardoestrada/design-system';
import { Copy, Trash2 } from '@bernardoestrada/design-system/icons';
import type { CreatedToken, Me, TokenScope } from '@pagebin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmModal } from '../components/ConfirmModal';
import { api, errorText } from '../lib/api';
import { timeAgo } from '../lib/format';
import { keys, useApps, useMe, useMeta, useTokens } from '../lib/queries';

export function SettingsPage() {
  const { tab = 'profile' } = useParams();
  const navigate = useNavigate();
  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <h1 className="text-2xl font-bold">Settings</h1>
      <Tabs
        value={tab}
        onChange={(id) => navigate(`/settings/${id}`, { replace: true })}
        items={[
          { id: 'profile', label: 'Profile', content: <ProfileTab /> },
          { id: 'tokens', label: 'API tokens', content: <TokensTab /> },
          { id: 'apps', label: 'Connected apps', content: <AppsTab /> },
        ]}
      />
    </div>
  );
}

function ProfileTab() {
  const me = useMe();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDisplayName(me.data?.displayName ?? '');
    setEmail(me.data?.email ?? '');
  }, [me.data]);
  if (!me.data) return null;
  const oidc = me.data.authSource === 'oidc';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await api<Me>('/auth/profile', { method: 'PATCH', body: { displayName, ...(oidc ? {} : { email: email || null }) } });
      qc.setQueryData(keys.me, updated);
      toast({ variant: 'success', message: 'Profile saved.' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1 rounded-box border border-base-300 bg-base-100 p-4">
        <Input label="Username" value={me.data.username} disabled className="w-full" />
        <Input label="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} className="w-full" />
        <Input
          label="Email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={oidc}
          hint={oidc ? 'Managed by your sign-in provider.' : undefined}
          className="w-full"
        />
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" loading={busy} className="mt-2 self-start">
          Save
        </Button>
      </form>
      <div className="flex flex-col gap-2 rounded-box border border-base-300 bg-base-100 p-4">
        <h3 className="font-semibold">Password</h3>
        <p className="text-sm opacity-70">Changing your password signs you out on other devices.</p>
        <Link to="/change-password?next=/settings" className="btn btn-sm self-start">
          Change password
        </Link>
      </div>
    </div>
  );
}

function TokensTab() {
  const tokens = useTokens();
  const meta = useMeta();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const mcpUrl = `${meta.data?.publicUrl ?? location.origin}/mcp`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-sm">
          <p>
            Tokens let scripts and AI agents use {meta.data?.serviceName} as you. MCP endpoint: <code className="rounded bg-base-200 px-1.5 py-0.5">{mcpUrl}</code>
          </p>
          <p className="mt-1 opacity-70">Send the token as <code>Authorization: Bearer pb_…</code>.</p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}>
          New token
        </Button>
      </div>
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Scopes</th>
              <th className="hidden sm:table-cell">Last used</th>
              <th className="hidden sm:table-cell">Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.data?.length === 0 && (
              <tr>
                <td colSpan={5} className="text-center text-sm opacity-60">
                  No tokens yet.
                </td>
              </tr>
            )}
            {tokens.data?.map((t) => (
              <tr key={t.id}>
                <td className="font-medium">{t.name}</td>
                <td className="space-x-1">
                  {t.scopes.map((s) => (
                    <Badge key={s} size="sm" variant="ghost">
                      {s}
                    </Badge>
                  ))}
                </td>
                <td className="hidden text-sm sm:table-cell">{t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Never'}</td>
                <td className="hidden text-sm sm:table-cell">{t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'Never'}</td>
                <td className="text-right">
                  <button type="button" className="btn btn-ghost btn-xs" aria-label={`Revoke ${t.name}`} onClick={() => setRevoking(t.id)}>
                    <Trash2 className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CreateTokenModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(t) => {
          setCreating(false);
          setCreated(t);
          void qc.invalidateQueries({ queryKey: keys.tokens });
        }}
      />
      <Modal open={!!created} onClose={() => setCreated(null)} title="Copy your token" persistent>
        <p className="mb-3 text-sm">This is the only time it's shown. Store it somewhere safe.</p>
        <div className="join w-full">
          <input className="input join-item w-full font-mono text-xs" readOnly value={created?.token ?? ''} onFocus={(e) => e.target.select()} />
          <Button
            className="join-item"
            onClick={() => {
              void navigator.clipboard.writeText(created?.token ?? '');
              toast({ variant: 'success', message: 'Token copied.' });
            }}
          >
            <Copy className="size-4" />
          </Button>
        </div>
        <div className="modal-action">
          <Button onClick={() => setCreated(null)}>Done</Button>
        </div>
      </Modal>
      <ConfirmModal
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title="Revoke token?"
        confirmLabel="Revoke"
        danger
        onConfirm={async () => {
          await api(`/tokens/${revoking}`, { method: 'DELETE' });
          await qc.invalidateQueries({ queryKey: keys.tokens });
        }}
      >
        Anything using it stops working immediately.
      </ConfirmModal>
    </div>
  );
}

function CreateTokenModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (t: CreatedToken) => void }) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(['pages:read', 'pages:write']);
  const [expires, setExpires] = useState('90');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (s: TokenScope) => setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const t = await api<CreatedToken>('/tokens', { body: { name, scopes, expiresInDays: expires ? Number(expires) : null } });
      setName('');
      onCreated(t);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New API token">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
        <Input label="Name" placeholder="e.g. Claude Code on laptop" value={name} onChange={(e) => setName(e.target.value)} required className="w-full" />
        <fieldset className="fieldset">
          <legend className="fieldset-legend">Scopes</legend>
          <Checkbox label="pages:read — list and read pages" checked={scopes.includes('pages:read')} onChange={() => toggle('pages:read')} size="sm" />
          <Checkbox label="pages:write — create, update and delete pages" checked={scopes.includes('pages:write')} onChange={() => toggle('pages:write')} size="sm" />
        </fieldset>
        <Select
          label="Expires"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
          className="w-full"
          options={[
            { value: '30', label: 'In 30 days' },
            { value: '90', label: 'In 90 days' },
            { value: '365', label: 'In a year' },
            { value: '', label: 'Never' },
          ]}
        />
        {error && <Alert variant="error">{error}</Alert>}
        <div className="modal-action">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!scopes.length}>
            Create token
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AppsTab() {
  const apps = useApps();
  const qc = useQueryClient();
  const { toast } = useToast();
  const revoke = async (clientId: string) => {
    try {
      await api(`/oauth/apps/${clientId}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: keys.apps });
    } catch (err) {
      toast({ variant: 'error', message: errorText(err) });
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm opacity-70">Apps you connected with OAuth (for example an MCP client).</p>
      <ul className="divide-y divide-base-300 rounded-box border border-base-300 bg-base-100">
        {apps.data?.length === 0 && <li className="p-4 text-center text-sm opacity-60">No connected apps.</li>}
        {apps.data?.map((a) => (
          <li key={a.clientId} className="flex items-center justify-between gap-3 p-4">
            <div>
              <div className="font-medium">{a.name}</div>
              <div className="text-xs opacity-60">Authorized {timeAgo(a.lastAuthorizedAt)}</div>
            </div>
            <Button size="sm" variant="outline" onClick={() => void revoke(a.clientId)}>
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
