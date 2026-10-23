import { Loading, ToastProvider } from '@bernardoestrada/design-system';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import './index.css';
import { ApiError } from './lib/api';
import { useMeta } from './lib/queries';
import { ThemeProvider } from './lib/theme';
import { router } from './router';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
});

function Root() {
  const meta = useMeta();
  useEffect(() => {
    if (meta.data) document.title = meta.data.serviceName;
  }, [meta.data]);

  if (!meta.data) {
    return (
      <div className="grid min-h-screen place-items-center">
        {meta.error ? <p className="text-error">Could not reach the server.</p> : <Loading size="lg" />}
      </div>
    );
  }
  return (
    <ThemeProvider defaultFamily={meta.data.defaultTheme}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>
  </StrictMode>,
);
