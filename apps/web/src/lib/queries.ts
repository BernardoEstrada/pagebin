import type {
  AccessView,
  AdminUser,
  CreatedToken,
  FeedResponse,
  FeedScope,
  FeedSort,
  FolderNode,
  Me,
  MetaInfo,
  OAuthAppSummary,
  PageDetail,
  TagNode,
  ThemeFamily,
  TokenSummary,
  UserSummary,
  VersionFile,
} from '@pagebin/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export const keys = {
  meta: ['meta'] as const,
  me: ['me'] as const,
  themes: ['themes'] as const,
  feed: (p: object) => ['feed', p] as const,
  page: (slug: string) => ['page', slug] as const,
  files: (slug: string, hash: string) => ['files', slug, hash] as const,
  access: (slug: string) => ['access', slug] as const,
  folders: ['folders'] as const,
  tags: ['tags'] as const,
  tokens: ['tokens'] as const,
  apps: ['apps'] as const,
  users: ['users'] as const,
};

export const useMeta = () => useQuery({ queryKey: keys.meta, queryFn: () => api<MetaInfo>('/meta'), staleTime: 5 * 60_000 });

export const useMe = () =>
  useQuery({ queryKey: keys.me, queryFn: async () => (await api<{ user: Me | null }>('/auth/me')).user, staleTime: 60_000 });

export const useThemes = () =>
  useQuery({
    queryKey: keys.themes,
    queryFn: () => api<{ families: ThemeFamily[]; default: string; snippet: string }>('/themes'),
    staleTime: Infinity,
  });

export interface FeedParams {
  scope: FeedScope;
  q?: string;
  folderId?: string;
  tagIds?: string[];
  sort: FeedSort;
}

export const useFeed = (p: FeedParams) =>
  useQuery({
    queryKey: keys.feed(p),
    queryFn: () =>
      api<FeedResponse>('/pages', {
        query: { scope: p.scope, q: p.q, folderId: p.folderId, tagIds: p.tagIds?.join(','), sort: p.sort, limit: 120 },
      }),
    placeholderData: (prev) => prev,
  });

export const usePage = (slug: string) => useQuery({ queryKey: keys.page(slug), queryFn: () => api<PageDetail>(`/pages/${slug}`) });

export const useVersionFiles = (slug: string, hash: string | null | undefined) =>
  useQuery({
    queryKey: keys.files(slug, hash ?? ''),
    queryFn: () => api<{ hash: string; files: VersionFile[] }>(`/pages/${slug}/versions/${hash}`),
    enabled: !!hash,
  });

export const fetchFile = (slug: string, hash: string, path: string) =>
  api<{ path: string; contentType: string; encoding: 'utf8' | 'base64'; content: string }>(`/pages/${slug}/versions/${hash}/file`, {
    query: { path },
  });

export const usePageAccess = (slug: string) => useQuery({ queryKey: keys.access(slug), queryFn: () => api<AccessView>(`/pages/${slug}/access`) });

export const useFolders = () => useQuery({ queryKey: keys.folders, queryFn: () => api<FolderNode[]>('/folders') });
export const useTags = () => useQuery({ queryKey: keys.tags, queryFn: () => api<TagNode[]>('/tags') });
export const useTokens = () => useQuery({ queryKey: keys.tokens, queryFn: () => api<TokenSummary[]>('/tokens') });
export const useApps = () => useQuery({ queryKey: keys.apps, queryFn: () => api<OAuthAppSummary[]>('/oauth/apps') });
export const useUsers = () => useQuery({ queryKey: keys.users, queryFn: () => api<AdminUser[]>('/users') });

export const searchUsers = (q: string) => api<UserSummary[]>('/users/search', { query: { q } });

/** Invalidates everything that lists pages, folders or tags. */
export function useRefreshLists() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['feed'] }),
      qc.invalidateQueries({ queryKey: keys.folders }),
      qc.invalidateQueries({ queryKey: keys.tags }),
    ]);
}

export function usePin() {
  const refresh = useRefreshLists();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, scope, pinned }: { slug: string; scope: 'me' | 'everyone'; pinned: boolean }) =>
      api<void>(`/pages/${slug}/pin`, { method: pinned ? 'PUT' : 'DELETE', query: { scope } }),
    onSuccess: (_d, v) => {
      void refresh();
      void qc.invalidateQueries({ queryKey: keys.page(v.slug) });
    },
  });
}

export type { CreatedToken };
