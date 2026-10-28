import { Alert, Button, Loading } from '@bernardoestrada/design-system';
import { ShieldCheck } from '@bernardoestrada/design-system/icons';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { api, errorText } from '../lib/api';
import { useMe, useMeta } from '../lib/queries';

const scopeText: Record<string, string> = {
  'pages:read': 'See the pages you have access to',
  'pages:write': 'Create, update and delete pages you own',
};

/** OAuth consent screen for MCP clients. */
export function OAuthAuthorizePage() {
  const me = useMe();
  const meta = useMeta();
  const location = useLocation();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = Object.fromEntries(params.entries());

  const info = useQuery({
    queryKey: ['oauth-info', params.toString()],
    queryFn: () => api<{ clientName: string; redirectHost: string; scopes: string[] }>('/oauth/authorize/info', { query: request }),
    enabled: !!me.data,
    retry: false,
  });

  if (me.isLoading) return null;
  if (!me.data) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { redirectTo } = await api<{ redirectTo: string }>('/oauth/authorize/decision', { body: { ...request, approve } });
      window.location.assign(redirectTo);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-base-200 px-4">
      <div className="card w-full max-w-md border border-base-300 bg-base-100 shadow-sm">
        <div className="card-body gap-4">
          <div className="flex items-center gap-3">
            <ShieldCheck className="size-8 text-primary" />
            <h1 className="text-lg font-semibold">Connect to {meta.data?.serviceName}</h1>
          </div>
          {info.isLoading && <Loading />}
          {info.error && <Alert variant="error">{errorText(info.error)}</Alert>}
          {info.data && (
            <>
              <p className="text-sm">
                <strong>{info.data.clientName}</strong> wants to act as <strong>{me.data.displayName}</strong>. It will be able to:
              </p>
              <ul className="list-inside list-disc text-sm">
                {info.data.scopes.map((s) => (
                  <li key={s}>{scopeText[s] ?? s}</li>
                ))}
              </ul>
              <p className="text-xs opacity-60">
                You'll be sent back to <code>{info.data.redirectHost}</code>. You can revoke access any time in Settings → Connected apps.
              </p>
              {error && <Alert variant="error">{error}</Alert>}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => void decide(false)}>
                  Deny
                </Button>
                <Button loading={busy} onClick={() => void decide(true)}>
                  Allow
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
