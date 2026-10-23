import { Loading } from '@bernardoestrada/design-system';
import { lazy, type ReactNode, Suspense } from 'react';
import { createBrowserRouter, Navigate, Outlet, useLocation } from 'react-router';
import { Layout } from './components/Layout';
import { useMe, useMeta } from './lib/queries';
import { ChangePasswordPage, LoginPage, SetupPage } from './routes/AuthPages';
import { FeedPage } from './routes/FeedPage';
import { NotFoundPage } from './routes/NotFoundPage';
import { OAuthAuthorizePage } from './routes/OAuthAuthorizePage';

// Editor-heavy screens (CodeMirror) load on demand.
const NewPage = lazy(() => import('./routes/NewPage').then((m) => ({ default: m.NewPage })));
const ManagePage = lazy(() => import('./routes/ManagePage').then((m) => ({ default: m.ManagePage })));
const SettingsPage = lazy(() => import('./routes/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const AdminPage = lazy(() => import('./routes/AdminPage').then((m) => ({ default: m.AdminPage })));

const page = (node: ReactNode) => <Suspense fallback={<FullScreenLoading />}>{node}</Suspense>;

/** Sends first-time installs to /setup and users with temporary passwords to /change-password. */
function Gate() {
  const meta = useMeta();
  const me = useMe();
  const { pathname } = useLocation();
  if (me.isLoading) return <FullScreenLoading />;
  if (meta.data?.setupRequired && pathname !== '/setup') return <Navigate to="/setup" replace />;
  if (me.data?.mustChangePassword && pathname !== '/change-password') return <Navigate to="/change-password" replace />;
  return <Outlet />;
}

export function RequireAuth({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const me = useMe();
  const location = useLocation();
  if (me.isLoading) return <FullScreenLoading />;
  if (!me.data) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (admin && me.data.role !== 'admin') return <NotFoundPage />;
  return <>{children}</>;
}

function FullScreenLoading() {
  return (
    <div className="grid min-h-[50vh] place-items-center">
      <Loading size="lg" />
    </div>
  );
}

export const router = createBrowserRouter([
  {
    element: <Gate />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/setup', element: <SetupPage /> },
      { path: '/change-password', element: <ChangePasswordPage /> },
      { path: '/oauth/authorize', element: <OAuthAuthorizePage /> },
      {
        element: <Layout />,
        children: [
          { index: true, element: <FeedPage /> },
          { path: '/folders/:folderId', element: <FeedPage /> },
          { path: '/tags/:tagId', element: <FeedPage /> },
          { path: '/new', element: <RequireAuth>{page(<NewPage />)}</RequireAuth> },
          { path: '/manage/:slug/:tab?', element: page(<ManagePage />) },
          { path: '/settings/:tab?', element: <RequireAuth>{page(<SettingsPage />)}</RequireAuth> },
          { path: '/admin/:tab?', element: <RequireAuth admin>{page(<AdminPage />)}</RequireAuth> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
