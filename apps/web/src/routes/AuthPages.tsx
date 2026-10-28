import { Alert, Button, Input } from '@bernardoestrada/design-system';
import { KeyRound } from '@bernardoestrada/design-system/icons';
import type { Me } from '@pagebin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, errorText } from '../lib/api';
import { safeNext } from '../lib/format';
import { keys, useMe, useMeta } from '../lib/queries';

function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const meta = useMeta();
  return (
    <div className="grid min-h-screen place-items-center bg-base-200 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-2xl font-bold">
          <img src="/_app/favicon.svg" alt="" className="size-8" />
          {meta.data?.serviceName}
        </div>
        <div className="card border border-base-300 bg-base-100 shadow-sm">
          <div className="card-body gap-4">
            <div>
              <h1 className="text-lg font-semibold">{title}</h1>
              {subtitle && <p className="text-sm opacity-70">{subtitle}</p>}
            </div>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

function go(next: string) {
  // Absolute URLs (pages host) need a full navigation.
  if (/^https?:/.test(next)) window.location.assign(next);
  return next;
}

export function LoginPage() {
  const meta = useMeta();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'), meta.data);
  const forceLocal = params.get('local') === '1';
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(params.get('error'));

  if (me.data && !me.data.mustChangePassword) {
    if (/^https?:/.test(next)) {
      go(next);
      return null;
    }
    return <Navigate to={next} replace />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api<{ user: Me }>('/auth/login', { body: { login, password }, query: forceLocal ? { local: 1 } : undefined });
      qc.setQueryData(keys.me, user);
      await qc.invalidateQueries();
      if (user.mustChangePassword) navigate(`/change-password?next=${encodeURIComponent(next)}`);
      else if (/^https?:/.test(next)) go(next);
      else navigate(next, { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const showPassword = meta.data?.passwordLogin || forceLocal;
  return (
    <AuthShell title="Sign in">
      {error && <Alert variant="error">{error}</Alert>}
      {showPassword && (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
          <Input label="Username or email" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required autoFocus className="w-full" />
          <Input label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required className="w-full" />
          <Button type="submit" loading={busy} className="mt-3 w-full">
            Sign in
          </Button>
        </form>
      )}
      {meta.data?.oidc.enabled && (
        <>
          {showPassword && <div className="divider my-0 text-xs opacity-60">or</div>}
          <a className="btn btn-outline w-full" href={`/api/auth/oidc/start?next=${encodeURIComponent(next.startsWith('/') ? next : '/')}`}>
            <KeyRound className="size-4" /> Sign in with {meta.data.oidc.label}
          </a>
        </>
      )}
      <p className="text-center text-xs opacity-60">Accounts are created by an admin.</p>
    </AuthShell>
  );
}

export function SetupPage() {
  const meta = useMeta();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ username: '', displayName: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (meta.data && !meta.data.setupRequired) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/setup', { body: { ...form, email: form.email || undefined, displayName: form.displayName || undefined } });
      await qc.invalidateQueries();
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <AuthShell title="Welcome" subtitle="Create the first admin account. This screen disappears once it exists.">
      {error && <Alert variant="error">{error}</Alert>}
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
        <Input label="Username" value={form.username} onChange={set('username')} required autoFocus autoComplete="username" className="w-full" />
        <Input label="Display name" value={form.displayName} onChange={set('displayName')} className="w-full" />
        <Input label="Email (optional)" type="email" value={form.email} onChange={set('email')} className="w-full" />
        <Input label="Password" type="password" value={form.password} onChange={set('password')} required minLength={8} autoComplete="new-password" hint="At least 8 characters." className="w-full" />
        <Button type="submit" loading={busy} className="mt-3 w-full">
          Create admin
        </Button>
      </form>
    </AuthShell>
  );
}

export function ChangePasswordPage() {
  const me = useMe();
  const meta = useMeta();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (me.isLoading) return null;
  if (!me.data) return <Navigate to="/login" replace />;
  const forced = me.data.mustChangePassword;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) {
      setError("The new passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/auth/change-password', { body: { currentPassword: current || undefined, newPassword: next } });
      await qc.invalidateQueries({ queryKey: keys.me });
      const dest = safeNext(params.get('next'), meta.data);
      if (/^https?:/.test(dest)) go(dest);
      else navigate(dest, { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      title={forced ? 'Choose your password' : 'Change password'}
      subtitle={forced ? 'You signed in with a temporary password. Pick your own to continue.' : undefined}
    >
      {error && <Alert variant="error">{error}</Alert>}
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
        <Input label={forced ? 'Temporary password' : 'Current password'} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required={me.data.authSource === 'local'} className="w-full" />
        <Input label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} autoComplete="new-password" hint="At least 8 characters." className="w-full" />
        <Input label="Repeat new password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" className="w-full" />
        <Button type="submit" loading={busy} className="mt-3 w-full">
          Save password
        </Button>
      </form>
    </AuthShell>
  );
}
