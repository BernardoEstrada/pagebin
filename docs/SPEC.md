# Pagebin — Product & Technical Spec

> Status: **implemented** (v0.1). Section 15 lists decisions made during the build; section 16 lists where the build deliberately differs from the first draft.

Pagebin is a self-hosted app for publishing static pages (HTML/CSS/JS, zip bundles, or Markdown) under a name, e.g. `http://share.internal/q3-report/`. People use it through a web UI; AI agents use it through an MCP server. Everything runs as **one Node process (NestJS) in one container**, backed by SQLite or an external PostgreSQL.

---

## 1. Glossary

| Term | Meaning |
|---|---|
| **Page** | A named, shareable site. Has a slug, metadata, visibility, and one or more versions. |
| **Slug** | The page's URL name: `/<slug>/`. |
| **Version** | An immutable snapshot of a page's files. Identified by a short hash. |
| **Default version** | The version served at `/<slug>/`. Chosen by owners. |
| **Asset** | One file inside a version (`index.html`, `app.js`, `img/logo.png`, …). |
| **Blob** | The stored bytes of an asset, addressed by SHA-256 (deduplicated across versions/pages). |
| **Folder** | Global, nestable container for pages. Grants access. |
| **Tag** | Global label for pages. Grants access. |
| **Grant** | `(user, role, resource)` where role ∈ {owner, viewer} and resource ∈ {page, folder, tag}. |
| **Admin** | Instance-wide superuser. |

---

## 2. Users & authentication

### 2.1 Accounts
- Fields: `username` (unique, required), `email` (unique, optional), `displayName`, `role` (`admin` | `member`), `status` (`active` | `disabled`), `mustChangePassword`, `authSource` (`local` | `oidc`).
- **No self sign-up.** Admins create users.
- **Creating a user / resetting a password:** the admin gets a random temporary password, shown **once** in a copy dialog, and sends it to the user. The user signs in with it and is forced to set their own password (`mustChangePassword`). A reset also signs the user out everywhere.
- **First run:** if the database has no users:
  - If `ADMIN_USERNAME` + `ADMIN_PASSWORD` are set, that admin is created on boot.
  - Otherwise `/setup` shows a one-time "create admin" form. It locks once a user exists.
- Login accepts **username or email** + password.
- Admin deletes a user → pages, folders and tags left with no owner are transferred to the deleting admin.

### 2.2 External OIDC (optional, env-configured)
- Enabled when `OIDC_ISSUER` is set. The login page shows a "Sign in with `${OIDC_BUTTON_LABEL}`" button.
- **Auto-creates accounts** on first OIDC login, but only if the user passes **both** filters (when set):
  - `OIDC_ALLOWED_DOMAINS`: email domain allow-list
  - `OIDC_ALLOWED_GROUPS`: group allow-list, read from `OIDC_GROUPS_CLAIM`
- `OIDC_ADMIN_GROUPS`: members get role `admin` (re-checked on every login).
- If an existing local account has the same **verified** email, the OIDC identity is linked to it.
- If the email is **unverified** and another account already uses it, a separate account is created without an email. Unverified emails never link accounts.
- Signing in through OIDC never asks for the initial password. If the account still has a temporary password, that password is discarded and the account becomes an `oidc` account. A password the user chose is kept.
- `PASSWORD_LOGIN_ENABLED=false` hides the password form (OIDC-only setups). The bootstrap admin can always use `/login?local=1`.

### 2.3 Sessions & tokens
| Client | Mechanism |
|---|---|
| Web UI | Session cookie `pagebin_session`: HttpOnly, `SameSite=Lax`, `Secure` when `PUBLIC_URL` is https (overridable via `COOKIE_SECURE`). Sessions stored in the DB, revocable, TTL `SESSION_TTL_DAYS`. |
| Scripts / MCP | **Personal API tokens** (`pb_…`): named, scoped (`pages:read`, `pages:write`), optional expiry, stored as SHA-256, shown once. Sent as `Authorization: Bearer`. |
| MCP clients (OAuth) | **OAuth 2.1** access + refresh tokens issued by Pagebin itself (see §8.3). |

- CSRF protection for cookie-authenticated mutations: `SameSite=Lax`, plus a required `X-Pagebin-Request: 1` header, plus an `Origin` check against `PUBLIC_URL`.
- Rate limits on login, password-page unlock and token endpoints.

---

## 3. Pages

### 3.1 Fields
`id`, `slug`, `title`, `description`, `visibility`, `passwordHash` (only for password pages), `folderId?`, tags (many), `defaultVersionId`, `banner` (`inherit` | `on` | `off`), link preview (`ogTitle?`, `ogDescription?`, `ogImagePath?`, which points at an asset inside the version), `createdBy`, `createdAt`, `updatedAt`.

### 3.2 Slug rules
- Lowercase `a–z`, `0–9`, `-`. 1–64 characters. Must start with a letter or digit.
- **Reserved** (cannot be page slugs): `api`, `mcp`, `_app`, `_theme`, `.well-known`, `login`, `logout`, `setup`, `change-password`, `new`, `manage`, `folders`, `tags`, `settings`, `admin`, `oauth`, `search`, `health`, `favicon.ico`, `robots.txt`, `manifest.webmanifest`. The list lives in one shared constant used by both server and UI.
- Slugs can be changed by owners. The old URL stops working; no redirects (out of scope).

### 3.3 Visibility
| Visibility | Who can open it | Shown in the feed to | Who can edit |
|---|---|---|---|
| **public** | Everyone, including signed-out visitors | Everyone (including the signed-out public feed) | Owners |
| **unlisted** | Anyone with the link | Owners and viewers only | Owners |
| **private** | Owners and viewers only | Owners and viewers only | Owners |
| **password** | Anyone with the link **and** the password. Owners and viewers skip the prompt. | Owners and viewers only | Owners |

"Owners and viewers" always means **effective** access (§5): direct, via a folder, or via a tag. Admins count as owners of everything.

### 3.4 Upload formats
1. **Paste / editor:** HTML typed into the CodeMirror editor → `index.html`.
2. **Single file:** a `.html` file becomes `index.html`.
3. **Multiple files / folder drop:** must contain `index.html` at the root (or the user picks the entry file, which is renamed to `index.html`).
4. **Zip:** extracted server-side. If everything sits inside a single top-level folder, that folder is unwrapped.
5. **Markdown:** a `.md` file or pasted Markdown is rendered at upload time into `index.html` using a minimal built-in template that links `/_theme/pagebin.css`. The source `.md` is kept as an asset so it can be edited later.

**Validation:**
- Total unpacked size ≤ `MAX_PAGE_SIZE_MB` (default 10). File count ≤ `MAX_FILES_PER_PAGE` (default 500).
- Zip-slip / absolute-path / symlink protection.
- Top-level asset names `version` and `~t` are **blocked** (they would clash with versioned URLs and asset keys, see §4).
- **Warnings** (non-blocking, shown in the UI and returned by the API/MCP):
  - absolute URLs like `src="/app.js"`, which break under `/<slug>/`
  - use of `localStorage`, `sessionStorage`, `indexedDB` or `document.cookie` while isolation mode is `sandbox`
  - no `<title>`

### 3.5 Versions
- Every upload or editor save creates a new version. Its **hash** is the first 10 hex characters of SHA-256 over the sorted manifest of `(path, blobHash)`. Re-uploading identical content returns the existing version.
- New versions become the default automatically, unless the upload sets `makeDefault: false`.
- Owners can **set the default version** and **delete versions**. The default version cannot be deleted (pick another first), and the last remaining version cannot be deleted.
- Version metadata: `hash`, `createdBy`, `createdAt`, `totalSize`, `fileCount`, optional `note` (commit-message style).

### 3.6 Features in scope
- **Live thumbnails** in the feed: a lazy-loaded, sandboxed `<iframe>` of the page, scaled down with CSS. No headless browser.
- **Link-preview metadata:** `og:title`, `og:description`, `og:image` and `twitter:card` are injected into `<head>` when the page doesn't define its own. They are emitted only for public and unlisted pages. Password and private pages get a generic "`${SERVICE_NAME}` — protected page" preview.
- **Download as zip:** any version, for anyone who can view it.
- **Duplicate:** copies the chosen version into a new page with a new slug. The person duplicating becomes the owner. Grants are not copied.
- **Pins** (§6).
- **"Shared via" banner:** a small fixed corner badge ("Shared via `${SERVICE_NAME}`"), rendered in a Shadow DOM so it can't clash with page styles. Per-page `banner` setting: `inherit` follows `SHARED_VIA_BANNER` (default `false`); `on` and `off` override it.

---

## 4. Serving pages (URLs, isolation, security)

### 4.1 URL map
| URL | Serves |
|---|---|
| `/<slug>` | 301 → `/<slug>/`, so relative asset paths resolve correctly |
| `/<slug>/` and `/<slug>/<path>` | Default version |
| `/<slug>/version/<hash>/…` | A specific version |
| `/<slug>/~t/<key>/…` and `/<slug>/version/<hash>/~t/<key>/…` | Assets of private/password pages, carrying a signed access key (§4.3) |

Requests for a directory serve its `index.html`. Missing assets get a plain 404. An unknown slug gets the SPA's 404 page.

### 4.2 Isolation modes (`PAGE_ISOLATION`)
Uploaded pages run arbitrary JavaScript. They must never act as the viewer against `/api`.

**`sandbox` (default).** Pages are served from the app's own host. Every HTML response gets:
```
Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads
```
The browser gives the document an opaque origin. It cannot read Pagebin cookies, and its requests to `/api` carry no session. Page assets get `Access-Control-Allow-Origin: *` so `fetch()` and ES modules of the page's own files keep working.
- **Limitation:** `localStorage`, `sessionStorage`, IndexedDB, cookies and service workers throw inside the page. The upload warnings and the Claude skill tell authors this.

**`origin`.** Requires `PAGES_URL`, a second hostname (e.g. `http://pages.share.internal`) pointing at the same container.
- Pages are served **only** on that host, without the sandbox header, so storage APIs work.
- The app host redirects `/<slug>/…` there.
- The pages host serves nothing but pages: no `/api`, no UI, no cookies from the app host.
- `localStorage` is shared by all pages on that host. This is documented.

### 4.3 Access to non-public pages
The access check runs on the **document request**, using the viewer's normal session.
- Assets loaded by a sandboxed document arrive **without** cookies.
- Therefore, when the server returns an authorized private or password page, it injects a `<base href="/<slug>/[version/<hash>/]~t/<key>/">` tag. It also injects a tiny inline script so that same-document `#anchor` links scroll instead of navigating.
- **`key`** = HMAC(`SESSION_SECRET`, pageId + versionId + expiry). It expires after `ASSET_KEY_TTL` (default 6h). It grants read access to **that page version's assets only**, so leaking it to the page's own JS is harmless.
- Pages can't read each other's private content, because they don't know each other's keys.
- In `origin` mode the pages host has no session. A private-page document request triggers a redirect handshake:
  1. Pages host redirects to `PUBLIC_URL/api/pages/<slug>/grant?return=…`.
  2. The app host checks the session and issues a 60-second signed grant.
  3. Back on the pages host, the grant is exchanged for the same `~t` key and the clean URL is restored with `history.replaceState`.

### 4.4 Password pages
- When a visitor without effective access requests the document, the server returns a small server-rendered prompt page (branded with `SERVICE_NAME`).
- The prompt posts to `/<slug>/~unlock` (handled by the page server, so it works on the pages host too). It's rate-limited and sets `pagebin_unlock_<pageId>` (HttpOnly, `Path=/<slug>/`, `SameSite=Lax`). The value is signed and bound to a fingerprint of the current password hash, so changing the password re-locks the page. TTL: 7 days.
- Owners and viewers never see the prompt.

### 4.5 Response headers for pages
- Correct `Content-Type` by file extension.
- `X-Content-Type-Options: nosniff`.
- Caching:
  - Default-version HTML: `Cache-Control: no-cache` + ETag.
  - Versioned URLs: `public, max-age=31536000, immutable` for public pages; `private` for all others.
- `Referrer-Policy: strict-origin-when-cross-origin`.

---

## 5. Permissions

### 5.1 Grants
`grant(userId, role: owner|viewer, resourceType: page|folder|tag, resourceId)`.
- **Pending grants:** a grant may target an **email** with no account yet. It activates automatically when an account with that verified email is created (by an admin, or by OIDC auto-provisioning).

### 5.2 Effective role on a page
```
effectiveRole(user, page) = max(
  admin ? owner : none,
  direct grant on page,
  grant on page.folder or ANY ancestor folder,   // nested folders inherit
  grant on ANY of page.tags,
)
canView(user, page)  = effectiveRole ≥ viewer
                       OR visibility = public
                       OR visibility = unlisted                 (by link)
                       OR visibility = password AND unlocked    (by link)
canEdit(user, page)  = effectiveRole = owner
```
- **Owner access passes down** exactly like viewer access: a folder owner or tag owner is an owner of every page inside.
- Each access source is independent. Removing a user from tag `docs` removes every page they could reach **only** through `docs`. A direct page grant, or access via a folder or another tag, keeps working.
- Grants on a page never imply anything about its folder or tags, and vice versa.

### 5.3 What owners can do
| Action | Requirement |
|---|---|
| Edit content, upload versions, set default, delete versions | Page owner |
| Change title / slug / description / visibility / password / link preview / banner | Page owner |
| Manage the page's grants | Page owner |
| Delete page | Page owner |
| Move a page into folder F | Owner of the page **and** owner of F |
| Remove a page from a folder | Owner of the page (folder owners qualify through inheritance) |
| Add tag T to a page | Owner of the page **and** owner of T |
| Remove tag T from a page | Owner of the page or owner of T |
| Create folder / tag | Any signed-in user. The creator becomes owner. |
| Rename, delete, or manage grants on a folder/tag | Owner of that folder/tag (or of an ancestor folder) |
| Move folder F into folder P | Owner of F **and** owner of P. No cycles allowed. |
| Anything | Admin |

Viewers cannot re-share.

### 5.4 Seeing folders and tags
A folder or tag is **visible** to a user when the user:
- has a grant on it (for folders, a grant on an ancestor also counts), **or**
- can view at least one page in it (for folders, any descendant page).

Ancestors of a visible folder appear as breadcrumbs (name only). Opening a folder or tag lists **only** the pages the user can see.

**Signed-out visitors** see a folder or tag when it contains at least one public page; inside it they see only public pages.

### 5.5 Deleting folders and tags
- **Delete folder:** its pages and subfolders move up to the parent, or to the top level. Nothing else is deleted. Grants on the folder are removed, so people whose only access came from it lose it.
- **Delete tag:** removed from all pages; its grants are removed.

### 5.6 Implementation notes
- Folders store a materialized path (`/rootId/childId/…`) so ancestor and descendant checks are single indexed `LIKE` queries on both SQLite and Postgres.
- One `PermissionService` builds the "visible pages for user U" query and the "effective role on page P" check. The feed, folders, tags, search, the MCP tools and page serving all use it.
- The permission matrix gets dense unit tests run against **both** SQLite and Postgres.

---

## 6. Feed & pins

- **`/` signed out:** the public feed (public pages only) plus the public folder and tag sidebar.
- **`/` signed in:** tabs **All** · **Mine** (I'm an owner) · **Shared with me** (viewer, not owner) · **Pinned**. "All" = public pages + every page with an effective grant (unlisted and password pages only via grants).
- Filters: search over title, slug and description; folder; tags (multi-select, AND). Sort by updated, created or title.
- **Pins:**
  - **Pin for me:** private to the user.
  - **Pin for everyone:** shown pinned to **everyone who can see the page in their feed**. Any signed-in user who can see the page can pin it for everyone or **remove** an existing "pinned for everyone".
  - Pinned pages sort to the top of every tab: for-everyone pins first, then for-me pins, then the rest.
  - Signed-out visitors see for-everyone pins on public pages.

---

## 7. Frontend views

Stack: React 19 + Vite + React Router + TanStack Query + Tailwind v4 + DaisyUI v5 (built-in `light`/`dark` themes, following the system setting) + CodeMirror 6. Usable on phones, best on desktop: the sidebar becomes a drawer below the `lg` breakpoint.

| Route | View |
|---|---|
| `/` | **Feed.** Sidebar: folder tree + tags. Main: search, tabs, sort, card grid. Card: live thumbnail, title, slug, visibility badge, tags, owner avatars, ⋯ menu (open, copy link, pin for me, pin for everyone / unpin, manage). |
| `/folders/:id` | Feed scoped to a folder (and its subfolders) + breadcrumbs. For owners: rename, new subfolder, move, **Access**, delete. |
| `/tags/:id` | Feed scoped to a tag. For owners: rename, **Access**, delete. |
| `/new` | **Create page.** Source tabs: *Editor* (CodeMirror split view with live preview), *Upload* (drag-drop files/folder/zip), *Markdown* (split view). Side panel: slug (live availability check), title, description, visibility (+ password), folder, tags, collapsible "Link preview", banner. Shows warnings before publishing. |
| `/manage/:slug` | **Page detail.** Header: open, copy link, download zip. Tabs: *Preview* · *Edit* (file tree + CodeMirror split view; save = new version with optional note) · *Versions* (hash, date, author, size, default badge; open / set default / download / delete) · *Settings* (all metadata, duplicate, delete) · *Access* (direct owners/viewers, add by username or email (pending), plus a read-only list of **inherited** access showing its source, e.g. "via folder Reports"). |
| `/settings/profile` | Display name, email |
| `/settings/password` | Change password |
| `/settings/tokens` | Create (name, scopes, expiry; shown once), list (last used), revoke |
| `/settings/apps` | OAuth clients you've authorized; revoke |
| `/admin/users` | List; create (→ temp-password dialog); reset password; disable/enable; promote/demote; delete |
| `/admin/system` | Read-only effective configuration (secrets masked), storage usage, version |
| `/login` | Username/email + password; OIDC button |
| `/change-password` | Forced after a temp-password login |
| `/setup` | First-run admin creation |
| `/oauth/authorize` | OAuth consent ("*Claude Code* wants to read and write your pages") |
| `*` | 404 |

The **Access dialog** is one shared component for pages, folders and tags.

---

## 8. MCP server

### 8.1 Transport
Streamable HTTP only, at **`/mcp`**, stateless, using `@modelcontextprotocol/sdk`.

### 8.2 Tools
All tools act **as the authenticated user** and go through `PermissionService`.

| Tool | Input | Output |
|---|---|---|
| `create_page` | `slug`, `title`, `html` **or** `files[{path, content, encoding: utf8\|base64}]` **or** `markdown`; optional `description`, `visibility`, `password`, `folder` (path or id), `tags[]`, `ogTitle`, `ogDescription` | `url`, `slug`, `versionHash`, `warnings[]` |
| `update_page` | `slug`, same content options, optional `note`, `makeDefault` (default true); metadata fields optional | `url`, `versionUrl`, `versionHash`, `warnings[]` |
| `list_pages` | optional `query`, `folder`, `tag`, `scope: all\|mine\|shared`, `limit` | pages (slug, title, visibility, url, updatedAt) |
| `get_page` | `slug`, optional `versionHash`, `includeContent` (default: `index.html` only) | metadata, versions, file list, content |
| `delete_page` | `slug` | ok |
| `set_visibility` | `slug`, `visibility`, `password?` | ok |
| `list_themes` | — | available `/_theme/*.css` URLs + `data-theme` names + usage snippet |

Token scopes: read tools need `pages:read`; write tools need `pages:write`.

### 8.3 Authentication
- **Bearer API token**: always available. This is what the plugin defaults to.
- **OAuth 2.1** (`OAUTH_ENABLED`, default `true`):
  - authorization code + PKCE (S256)
  - Dynamic Client Registration (RFC 7591)
  - Authorization Server Metadata (RFC 8414) at `/.well-known/oauth-authorization-server`
  - Protected Resource Metadata (RFC 9728) at `/.well-known/oauth-protected-resource`
  - `401` responses on `/mcp` carry a `WWW-Authenticate` header pointing at that metadata
  - Endpoints under `/api/oauth/*`; the consent screen is the SPA route `/oauth/authorize`
  - **Plain HTTP is allowed.** Caveats, documented in the README:
    - Some MCP clients refuse OAuth to non-HTTPS, non-localhost URLs.
    - claude.ai / Claude Desktop remote connectors connect from Anthropic's cloud, so they cannot reach an internal-only host.
    - Claude Code connects from your machine and is unaffected.

---

## 9. Claude plugin (`plugin/`)

```
plugin/
├── .claude-plugin/plugin.json
├── .mcp.json                 # "pagebin": { type: "http", url: "${PAGEBIN_URL}/mcp",
│                             #   headersHelper: scripts/auth-headers.sh }
├── scripts/auth-headers.sh   # token from ~/.config/pagebin/token if present, else no header (OAuth)
├── commands/share.md         # /pagebin:share [file-or-dir] [slug] [visibility]
└── skills/pagebin/SKILL.md   # how to build good shareable pages
```
- The repo root also gets `.claude-plugin/marketplace.json`, so it installs with `/plugin marketplace add <owner>/<repo>`.
- **Auth:** OAuth by default. If `~/.config/pagebin/token` exists, the header script sends it as a Bearer token instead.
- **Skill content:**
  - prefer a single self-contained `index.html`; relative paths only
  - in sandbox mode, guard storage APIs with `try/catch`
  - offer a theme via `list_themes`: one `<link>` + `data-theme`
  - set `title`, description and link-preview fields
  - choose visibility deliberately (default **private** unless the user says otherwise)
  - always return the URL to the user
- **`/pagebin:share`:** bundles the given file or folder (inlining small assets when that's simpler), calls `create_page`, or `update_page` if the slug already exists and the user owns it, then prints the URL and warnings.

---

## 10. Themes (design system)

Themes come from `@bernardoestrada/design-system` **0.2.0** (GitHub Packages). It's used for the app UI and, optionally, for pages.

- **App UI:** design-system components and theme families. Each user picks a family plus light / dark / system (stored per browser). `DEFAULT_THEME` (default `navigator`) sets the starting family.
- **Pages:** the web build generates
  - `/_theme/pagebin.css`: daisyUI component styles + every design-system theme + readable typography defaults
  - `/_theme/theme.js`: applies the family's light/dark variant and follows the OS setting
  - `/_theme/themes.json`: the family list
- Each page has a **Theme** setting: none, `default` (= `DEFAULT_THEME`) or a family id. When set, the server injects the two tags into `<head>`. Pages can also include the tags themselves. Markdown pages default to `default`.
- In `origin` mode, theme URLs are absolute to `PAGES_URL`.
- See `DESIGN_SYSTEM.md` for the wiring and suggested design-system improvements.

---

## 11. Data model (Drizzle; SQLite + Postgres)

IDs are UUIDv7 strings stored as `text` on both databases (keeps one code path). Timestamps are UTC (`timestamptz` on Postgres, epoch milliseconds on SQLite).

| Table | Key columns |
|---|---|
| `users` | id, username ⓤ, email ⓤ?, display_name, password_hash?, role, status, must_change_password, auth_source, created_at, last_login_at |
| `oidc_identities` | id, user_id → users, issuer, subject (ⓤ issuer+subject) |
| `sessions` | id (hashed), user_id, created_at, expires_at, last_seen_at, user_agent, ip |
| `api_tokens` | id, user_id, name, token_hash ⓤ, scopes, created_at, last_used_at, expires_at? |
| `pages` | id, slug ⓤ, title, description, visibility, password_hash?, folder_id? → folders, default_version_id?, banner, theme?, og_title?, og_description?, og_image_path?, created_by, created_at, updated_at |
| `page_versions` | id, page_id, hash (ⓤ page_id+hash), note?, total_size, file_count, created_by, created_at |
| `page_assets` | id, version_id, path (ⓤ version_id+path), blob_hash → blobs, content_type, size |
| `blobs` | hash (pk, sha256), size, storage_driver (`local`), created_at (unreferenced blobs older than 10 min are collected hourly) |
| `folders` | id, name, parent_id?, path (materialized), created_by, created_at — ⓤ (parent_id, name) |
| `tags` | id, name ⓤ (case-insensitive), color?, created_by, created_at |
| `page_tags` | page_id, tag_id (pk both) |
| `grants` | id, resource_type, resource_id, user_id? , pending_email?, role, granted_by, created_at — ⓤ (resource_type, resource_id, user_id) |
| `pins` | id, page_id, scope_key (a user id, or `*` for everyone), pinned_by, created_at — ⓤ (page_id, scope_key) |
| `oauth_clients` | id, client_id ⓤ, name, redirect_uris, created_at |
| `oauth_codes` | code_hash, client_id, user_id, code_challenge, scopes, redirect_uri, expires_at |
| `oauth_tokens` | id, access_hash ⓤ, refresh_hash ⓤ, client_id, user_id, scopes, expires_at, refresh_expires_at, revoked_at? |

- **Two schema files** (`schema.pg.ts`, `schema.sqlite.ts`) built from shared column helpers, with **two migration folders** generated by `drizzle-kit`. A unit test checks the two schemas define the same tables and columns.
- Migrations run on boot when `MIGRATE_ON_START=true` (default).
- Services are written once against Drizzle's query builder. The dialect is picked at startup: `DATABASE_URL` starting with `postgres://` or `postgresql://` → Postgres (`pg`); otherwise SQLite (`@libsql/client`, async with real transactions) at `SQLITE_PATH`, with WAL mode on.

### Storage
- `StorageDriver` interface: `put(stream) → hash`, `get(hash) → stream`, `exists`, `delete`, `stat`.
- Only `LocalDiskDriver` for now: `STORAGE_LOCAL_PATH/sha256/ab/cd/<hash>`.
- The driver name is recorded per blob, so S3 or other locations can be added without migrating existing blobs.
- Unreferenced blobs are garbage-collected after version and page deletions.

---

## 12. Configuration

Every variable `X` can also be supplied as **`X__FILE`** or **`FILE__X`**, a path whose file contents become the value (Docker secrets). Setting more than one form of the same variable is a startup error. All config is validated with zod at boot, with clear error messages.

| Variable | Default | Notes |
|---|---|---|
| `SERVICE_NAME` | `Pagebin` | UI title, banner, password prompt, emails |
| `PUBLIC_URL` | `http://localhost:3000` | Used for absolute links, cookie `Secure`, OAuth issuer |
| `PAGES_URL` | — | Second host for `origin` isolation |
| `PAGE_ISOLATION` | `sandbox` | `sandbox` \| `origin` (requires `PAGES_URL`) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | |
| `DATA_DIR` | `/data` | |
| `DATABASE_URL` | — | Postgres if set; otherwise SQLite |
| `SQLITE_PATH` | `${DATA_DIR}/pagebin.db` | |
| `MIGRATE_ON_START` | `true` | |
| `STORAGE_DRIVER` | `local` | |
| `STORAGE_LOCAL_PATH` | `${DATA_DIR}/blobs` | |
| `MAX_PAGE_SIZE_MB` | `10` | Unpacked total per version |
| `MAX_FILES_PER_PAGE` | `500` | |
| `SESSION_SECRET` | **required** | ≥ 32 chars; signs cookies, asset keys, grants |
| `SESSION_TTL_DAYS` | `30` | |
| `COOKIE_SECURE` | `auto` | `auto` \| `true` \| `false` |
| `TRUST_PROXY` | `false` | `false` \| `true` \| hop count \| CIDR list; reverse proxy optional |
| `ASSET_KEY_TTL` | `6h` | |
| `SHARED_VIA_BANNER` | `false` | Default for pages whose banner setting is `inherit` |
| `DEFAULT_THEME` | `navigator` | Design-system family for the app default and pages set to "default" |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `ADMIN_EMAIL` | — | First-run bootstrap |
| `PASSWORD_LOGIN_ENABLED` | `true` | |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | — | Setting the issuer turns OIDC on |
| `OIDC_SCOPES` | `openid profile email` | |
| `OIDC_BUTTON_LABEL` | `SSO` | |
| `OIDC_ALLOWED_DOMAINS` / `OIDC_ALLOWED_GROUPS` / `OIDC_ADMIN_GROUPS` | — | Comma-separated |
| `OIDC_GROUPS_CLAIM` | `groups` | |
| `OAUTH_ENABLED` | `true` | MCP OAuth server |
| `OAUTH_ACCESS_TOKEN_TTL` / `OAUTH_REFRESH_TOKEN_TTL` | `1h` / `30d` | |
| `LOG_LEVEL` | `info` | |

---

## 13. Architecture & routing

### 13.1 Request routing (in order)
1. `/api/*` → Nest controllers (`app.setGlobalPrefix('api', { exclude: [...] })`), including `/api/health`.
2. `/mcp` → MCP controller (excluded from the prefix).
3. `/.well-known/oauth-*` → OAuth metadata (excluded).
4. `/_app/*` → built React assets via `@nestjs/serve-static` (Vite `base: '/_app/'`, immutable caching).
5. `/_theme/*` → theme CSS.
6. SPA routes (`/`, `/login`, `/new`, `/manage/*`, `/folders/*`, `/tags/*`, `/settings/*`, `/admin/*`, `/oauth/authorize`, `/setup`, `/change-password`) → `index.html`.
7. `/<slug>…` → `PageServingController`: looks up the page, checks permissions, serves the version.
8. Anything else → `index.html` with HTTP 404, so the SPA renders its 404 view.

`@nestjs/serve-static` handles step 4 and the `index.html` responses. It is **not** used as a blind catch-all, because unknown top-level paths are page slugs. Steps 6–8 run in a final fallback controller.

In `origin` mode, a host check routes requests for `PAGES_URL`'s hostname straight to step 7, and returns 404 for everything else on that host.

### 13.2 API surface (`/api`)
- **auth:** `POST auth/login`, `POST auth/logout`, `GET auth/me`, `POST auth/change-password`, `GET auth/oidc/start`, `GET auth/oidc/callback`, `POST setup`
- **meta:** `GET meta` (service name, isolation mode, OIDC enabled, limits — feeds the SPA)
- **users (admin):** `GET/POST users`, `PATCH/DELETE users/:id`, `POST users/:id/reset-password`
- **users (search):** `GET users/search?q=` (any member, for the Access dialog; returns username, display name, avatar)
- **meta:** `GET themes` (page theme families + snippet), `GET health`
- **pages:**
  - `GET pages` (feed query), `POST pages` (multipart or JSON), `GET/PATCH/DELETE pages/:slug`
  - `POST pages/:slug/duplicate`, `GET pages/:slug/grant` (origin-mode handshake), `GET pages/check-slug?slug=`, `POST pages/render-markdown` (editor preview)
  - Password unlock is `POST /<slug>/~unlock` (outside `/api`, see §4.4)
- **versions:** `GET/POST pages/:slug/versions` (POST also accepts a *patch*: `{ baseHash, files, delete }`), `GET pages/:slug/versions/:hash` (file list; `default` works as a hash), `GET pages/:slug/versions/:hash/file?path=` (contents as JSON, never raw on the app origin), `GET pages/:slug/versions/:hash/zip`, `POST pages/:slug/versions/:hash/default`, `DELETE pages/:slug/versions/:hash`
- **folders:** `GET/POST folders`, `PATCH/DELETE folders/:id`, `PUT pages/:slug/folder`
- **tags:** `GET/POST tags`, `PATCH/DELETE tags/:id`, `PUT/DELETE pages/:slug/tags/:tagId`
- **grants:** `GET/POST grants?resourceType=&resourceId=`, `DELETE grants/:id`, `GET pages/:slug/access` (direct + inherited)
- **pins:** `PUT/DELETE pages/:slug/pin?scope=me|everyone`
- **tokens:** `GET/POST tokens`, `DELETE tokens/:id`
- **oauth:** `POST oauth/register`, `GET oauth/authorize`, `POST oauth/authorize/decision`, `POST oauth/token`, `POST oauth/revoke`, `GET oauth/apps`, `DELETE oauth/apps/:clientId`

Request and response schemas are zod definitions in `packages/shared`, used by both the server (validation pipe) and the web app (typed client).

### 13.3 Project tree
```
pagebin/
├── .claude-plugin/marketplace.json
├── .github/workflows/
│   ├── ci.yml                    # lint, typecheck, unit (SQLite + Postgres service), e2e
│   └── release.yml               # multi-arch build → ghcr.io/<user>/pagebin (private)
├── apps/
│   ├── server/                   # NestJS
│   │   ├── src/
│   │   │   ├── main.ts           # global prefix, trust proxy, shutdown hooks
│   │   │   ├── app.module.ts     # ServeStaticModule wiring
│   │   │   ├── config/           # env + __FILE/FILE__ loader, zod schema
│   │   │   ├── db/               # dialect factory, schema.pg.ts, schema.sqlite.ts, repositories
│   │   │   ├── storage/          # StorageDriver, LocalDiskDriver, GC
│   │   │   ├── auth/             # sessions, local login, OIDC, guards, CSRF
│   │   │   ├── oauth/            # OAuth 2.1 AS + metadata
│   │   │   ├── users/
│   │   │   ├── permissions/      # PermissionService (+ dense tests)
│   │   │   ├── pages/            # CRUD, upload pipeline (zip, md, validation, warnings)
│   │   │   ├── versions/
│   │   │   ├── folders/  tags/  grants/  pins/  tokens/
│   │   │   ├── serving/          # PageServingController, isolation, asset keys, injection, password prompt
│   │   │   ├── themes/
│   │   │   ├── mcp/              # MCP server + tools
│   │   │   └── spa/              # SPA fallback controller
│   │   ├── drizzle/pg/  drizzle/sqlite/   # migrations
│   │   ├── test/                 # unit + integration
│   │   └── package.json
│   └── web/                      # React + Vite
│       ├── src/
│       │   ├── main.tsx  router.tsx  index.css
│       │   ├── api/              # typed client (shared zod)
│       │   ├── components/       # AccessDialog, PageCard, Thumbnail, FolderTree, CodeSplitEditor, …
│       │   ├── routes/           # feed, folders, tags, new, manage, settings, admin, auth, oauth
│       │   └── theme/            # ThemeProvider (design-system swap point)
│       ├── vite.config.ts        # base '/_app/', dev proxy → :3000
│       └── package.json
├── packages/shared/              # zod schemas, reserved slugs, constants, types
├── plugin/                       # Claude plugin (§9)
├── e2e/                          # Playwright smoke tests
├── docs/SPEC.md
├── DESIGN_SYSTEM.md
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json                  # Yarn workspaces
└── README.md
```

---

## 14. Delivery

### 14.1 Dockerfile (multi-stage, single process)
1. **web-build:** `node:24-slim`, install workspace deps, `yarn workspace @pagebin/web build` → `apps/web/dist`.
2. **server-build:** `node:24-slim` + build tools (for `better-sqlite3`/argon2 if prebuilt binaries are missing), build the server, then prune to production deps.
3. **runtime:** a clean `node:24-slim`. Copy the server `dist`, production `node_modules`, migrations, and the web `dist` → `apps/server/client/`.
   - Runs as the non-root `node` user.
   - `VOLUME /data`, `EXPOSE 3000`, `HEALTHCHECK` via `/api/health`.
   - `CMD ["node", "dist/main.js"]`.
   - Nest shutdown hooks handle SIGTERM.

The GitHub Packages token (needed once the design system is installed) is passed with a BuildKit `--secret` and is never stored in an image layer.

### 14.2 docker-compose.yml
- **`app`:** the image, port 3000, `./data:/data`, `.env`, a Docker secret example for `SESSION_SECRET__FILE`.
- **`postgres`:** behind `profiles: [postgres]`, so `docker compose up` = SQLite and `docker compose --profile postgres up` = Postgres. Has a healthcheck, and `app` waits for it when the profile is active.

### 14.3 GitHub Actions
- **ci.yml** (PRs + main): install → lint → typecheck → unit tests (SQLite, plus a Postgres service container) → build → Playwright smoke tests.
- **release.yml** (`v*` tags only; pushes to main just run CI): buildx `linux/amd64,linux/arm64`, push to `ghcr.io/<your-user>/pagebin` with tags `X.Y.Z`, `X.Y`, `sha-<short>`, and `latest` (newest stable tag, not pre-releases). The package is private when linked to a private repo.

### 14.4 Tests
- **Unit (Vitest):** permission matrix (both dialects), config loader (`__FILE` / `FILE__`), slug rules, upload validation (zip-slip, size, blocked names), version hashing, asset keys, HTML injection.
- **E2E smoke (Playwright, against the built server):**
  - setup admin → login
  - create page via the editor → open it → check the sandbox CSP header is present
  - private page denied to signed-out visitors and assets load for the owner
  - password page unlock
  - MCP `create_page` with an API token

---

## 15. Decisions I made (veto any)

1. **Yarn 4 workspaces** (`nodeLinker: node-modules`), matching your design-system repo. Yarn's new-package age gate is left on.
2. **Node 24 LTS**, **NestJS 12** (ESM), **React 19**, **React Router 8**, **Vite 8**, **TypeScript 6** (TypeScript 7 isn't supported by typescript-eslint yet).
3. **Pending email grants** (§5.1) replace "invite by email": with admin-only sign-ups, sharing to an email waits for that account to exist. No SMTP for now.
4. **Slug changes don't redirect** (that feature wasn't picked).
5. **Admins see everything,** including private pages, and appear as owners in permission checks.
6. **Viewers cannot re-share.**
7. **Plugin defaults to OAuth;** an API token in `~/.config/pagebin/token` is the alternative (see §9).
8. **Markdown is rendered once at upload,** not on every request.
9. **Pin for everyone / unpin for everyone** is open to any signed-in user who can see the page, as you specified.

## 16. Differences from the first draft

- **Design system 0.2.0 instead of 0.1.0.** 0.2.0 adds the Modal, Tabs, Select, Toast, Dropdown and Alert components the UI uses.
- **Editor previews** run in a dedicated sandboxed document at `/_preview`. The app's own CSP would block inline scripts in a `srcdoc` iframe.
- **Password unlock** moved from `/api/pages/:slug/unlock` to `/<slug>/~unlock`, so it also works on the pages host in origin mode.
- **SQLite driver** is `@libsql/client` instead of `better-sqlite3`: its async transactions work with the same service code as Postgres.
- **`@nestjs/serve-static`** serves `/_app`, `/_theme` and the SPA routes (`renderPath` is a RegExp of SPA routes). Page slugs are handled by an Express middleware registered before Nest's router, so DI-backed services still do the work.
