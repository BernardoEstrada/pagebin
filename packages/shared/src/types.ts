import type {
  BannerMode,
  ResourceType,
  Role,
  TokenScope,
  UserRole,
  Visibility,
} from './constants.js';

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
}

export interface Me extends UserSummary {
  email: string | null;
  role: UserRole;
  mustChangePassword: boolean;
  authSource: 'local' | 'oidc';
}

export interface AdminUser extends Me {
  status: 'active' | 'disabled';
  createdAt: string;
  lastLoginAt: string | null;
}

export interface TagSummary {
  id: string;
  name: string;
  /** Hex color, or null for the default. */
  color: string | null;
  /** Icon name for DynamicIcon (Lucide / Lucide Lab), or null for the default "#" icon. */
  icon: string | null;
}

export interface PageSummary {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  visibility: Visibility;
  url: string;
  folderId: string | null;
  tags: TagSummary[];
  owners: UserSummary[];
  /** The viewer's effective role, or null when they only see it through visibility. */
  role: Role | null;
  pinned: { me: boolean; everyone: boolean };
  defaultVersionHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VersionSummary {
  id: string;
  hash: string;
  note: string | null;
  totalSize: number;
  fileCount: number;
  createdAt: string;
  createdBy: UserSummary | null;
  isDefault: boolean;
  url: string;
}

export interface PageDetail extends PageSummary {
  banner: BannerMode;
  theme: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImagePath: string | null;
  versions: VersionSummary[];
}

export interface VersionFile {
  path: string;
  size: number;
  contentType: string;
}

export interface UploadResult {
  page: PageDetail;
  version: VersionSummary;
  /** False when identical content already existed as a version. */
  created: boolean;
  warnings: string[];
}

export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
  /** Effective role on the folder, or null when visible only because it holds pages you can see. */
  role: Role | null;
}

export interface TagNode extends TagSummary {
  role: Role | null;
}

export interface FeedResponse {
  pages: PageSummary[];
  total: number;
}

export interface GrantView {
  id: string;
  role: Role;
  user: UserSummary | null;
  pendingEmail: string | null;
}

export interface InheritedGrantView {
  role: Role;
  user: UserSummary;
  via: { type: ResourceType; id: string; name: string };
}

export interface AccessView {
  direct: GrantView[];
  inherited: InheritedGrantView[];
  canManage: boolean;
}

export interface TokenSummary {
  id: string;
  name: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface CreatedToken extends TokenSummary {
  token: string;
}

export interface OAuthAppSummary {
  clientId: string;
  name: string;
  lastAuthorizedAt: string;
}

export interface ThemeFamily {
  id: string;
  name: string;
  light: string | null;
  dark: string | null;
}

export interface MetaInfo {
  serviceName: string;
  version: string;
  publicUrl: string;
  pagesUrl: string | null;
  isolation: 'sandbox' | 'origin';
  passwordLogin: boolean;
  oidc: { enabled: boolean; label: string };
  setupRequired: boolean;
  limits: { maxPageSizeMb: number; maxFilesPerPage: number };
  defaultTheme: string;
  sharedViaBanner: boolean;
}

export interface TempPasswordResult {
  user: AdminUser;
  temporaryPassword: string;
}
