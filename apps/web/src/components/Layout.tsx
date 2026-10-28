import { Button, Dropdown } from '@bernardoestrada/design-system';
import {
  LogOut,
  Menu,
  Palette,
  Plus,
  Search,
  Settings,
  Shield,
  UserRound,
} from '@bernardoestrada/design-system/icons';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';
import { api } from '../lib/api';
import { keys, useMe, useMeta } from '../lib/queries';
import { Sidebar } from './Sidebar';
import { ThemeModal } from './ThemeModal';

export function Layout() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setDrawerOpen(false), [location.pathname, location.search]);

  return (
    <div className="drawer lg:drawer-open">
      <input id="nav-drawer" type="checkbox" className="drawer-toggle" checked={drawerOpen} onChange={(e) => setDrawerOpen(e.target.checked)} />
      <div className="drawer-content flex min-h-screen min-w-0 flex-col">
        <Navbar onMenu={() => setDrawerOpen(true)} />
        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 lg:px-8 lg:py-7">
          <Outlet />
        </main>
      </div>
      <div className="drawer-side z-40">
        <label htmlFor="nav-drawer" aria-label="Close menu" className="drawer-overlay" />
        <Sidebar />
      </div>
    </div>
  );
}

function Navbar({ onMenu }: { onMenu: () => void }) {
  const me = useMe();
  const meta = useMeta();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [themeOpen, setThemeOpen] = useState(false);
  useEffect(() => setQ(params.get('q') ?? ''), [params]);

  const search = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams(params);
    if (q.trim()) next.set('q', q.trim());
    else next.delete('q');
    navigate({ pathname: location.pathname.startsWith('/folders/') || location.pathname.startsWith('/tags/') ? location.pathname : '/', search: next.toString() });
  };

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' });
    qc.clear();
    await qc.invalidateQueries({ queryKey: keys.me });
    navigate('/');
  };

  const user = me.data;
  return (
    <header className="navbar sticky top-0 z-30 gap-2 border-b border-base-300 bg-base-100/90 px-3 backdrop-blur lg:px-6">
      <div className="flex-none lg:hidden">
        <button type="button" className="btn btn-ghost btn-square" aria-label="Open menu" onClick={onMenu}>
          <Menu className="size-5" />
        </button>
      </div>
      <Link to="/" className="flex-none text-lg font-bold tracking-tight lg:hidden">
        {meta.data?.serviceName}
      </Link>
      <form onSubmit={search} className="flex min-w-0 flex-1 justify-center" role="search">
        <label className="input input-sm w-full max-w-md">
          <Search className="size-4 opacity-60" aria-hidden />
          <input type="search" placeholder="Search pages" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search pages" />
        </label>
      </form>
      <div className="flex flex-none items-center gap-1">
        {user ? (
          <>
            <Link to="/new" className="btn btn-primary btn-sm">
              <Plus className="size-4" />
              <span className="hidden sm:inline">New page</span>
            </Link>
            <Dropdown
              align="end"
              triggerVariant="ghost"
              trigger={
                <span className="flex items-center gap-2">
                  <Avatar name={user.displayName} />
                  <span className="hidden max-w-32 truncate md:inline">{user.displayName}</span>
                </span>
              }
              items={[
                { label: 'Settings', icon: <Settings className="size-4" />, onSelect: () => navigate('/settings') },
                ...(user.role === 'admin' ? [{ label: 'Admin', icon: <Shield className="size-4" />, onSelect: () => navigate('/admin') }] : []),
                { label: 'Theme', icon: <Palette className="size-4" />, onSelect: () => setThemeOpen(true) },
                { label: 'Sign out', icon: <LogOut className="size-4" />, onSelect: () => void logout() },
              ]}
            />
          </>
        ) : (
          <>
            <Button variant="ghost" size="sm" aria-label="Theme" onClick={() => setThemeOpen(true)}>
              <Palette className="size-4" />
            </Button>
            <Link to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} className="btn btn-sm">
              <UserRound className="size-4" />
              Sign in
            </Link>
          </>
        )}
      </div>
      <ThemeModal open={themeOpen} onClose={() => setThemeOpen(false)} />
    </header>
  );
}

export function Avatar({ name, size = 'sm' }: { name: string; size?: 'xs' | 'sm' }) {
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const dims = size === 'xs' ? 'size-6 text-[10px]' : 'size-8 text-xs';
  return (
    <span className="avatar avatar-placeholder" title={name}>
      <span className={`bg-neutral text-neutral-content grid place-items-center rounded-full ${dims}`}>
        <span className="leading-none">{initials || '?'}</span>
      </span>
    </span>
  );
}
