# Pagebin

Self-hosted sharing for static pages. Upload HTML/CSS/JS (a single file, a folder or a zip) or write Markdown, give it a name, and it's live at `https://your-host/<name>/`. AI agents can publish through the built-in MCP server.

- **One container, one process.** NestJS serves the API (`/api`), the MCP endpoint (`/mcp`), the React app and every uploaded page.
- **SQLite or Postgres.** SQLite by default; set `DATABASE_URL=postgres://…` to use Postgres.
- **Sharing built for teams.** Public, unlisted, private and password pages. Owners and viewers per page, and per folder or tag (access passes down).
- **Versions.** Every upload is kept. `/<name>/` serves the default version and `/<name>/version/<hash>/` serves a specific one.
- **Safe by default.** Uploaded JavaScript runs in a browser sandbox, so a page can never act as the person viewing it.
- **Themes** from `@bernardoestrada/design-system`, for the app and (optionally) for pages.

The full product spec is in [`docs/SPEC.md`](docs/SPEC.md).

---

## Quick start (Docker)

Pick a ready-made compose file from [`deploy/`](deploy/). Each one is self-contained and lists the important settings with comments:

| Setup                                         | File                                                         |
| --------------------------------------------- | ------------------------------------------------------------ |
| SQLite, exposed on a port (simplest)          | [`deploy/sqlite/compose.yml`](deploy/sqlite/compose.yml)     |
| Bundled Postgres                              | [`deploy/postgres/compose.yml`](deploy/postgres/compose.yml) |
| SQLite behind an existing Traefik, with HTTPS | [`deploy/traefik/compose.yml`](deploy/traefik/compose.yml)   |

```bash
mkdir pagebin && cd pagebin
curl -fsSLo compose.yml https://raw.githubusercontent.com/BernardoEstrada/pagebin/main/deploy/sqlite/compose.yml
# (private repo: copy the file over instead)

mkdir -p data secrets
sudo chown 1000:1000 data                          # see "Data folder permissions" below
openssl rand -base64 48 > secrets/session_secret
# Postgres setup only:
# echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env

# edit PUBLIC_URL (and the Traefik labels, if you use that file), then:
docker compose up -d
```

The image is private while the repo is private. Sign in first with a GitHub token that has `read:packages`: `docker login ghcr.io -u <github-user>`.

Open `PUBLIC_URL`. The first visit asks you to create the admin account (or set `ADMIN_USERNAME` / `ADMIN_PASSWORD`). After that, admins create accounts from **Admin → Users**. Each new user gets a temporary password to share, and chooses their own on first sign-in.

The [`docker-compose.yml`](docker-compose.yml) at the repo root is for working on Pagebin itself. It can build the image locally and reads `.env` (see [`.env.example`](.env.example)).

### Data folder permissions

The app runs as the unprivileged `node` user (uid/gid **1000**) and needs to write to `/data`. If you bind-mount a host folder and Docker creates it for you, the folder is owned by root and startup fails with:

```
ConnectionFailed("Unable to open connection to local database /data/pagebin.db: 14")
```

(SQLite error 14 means "can't open".) Fix it by giving the folder to uid 1000, then restart:

```bash
sudo mkdir -p ./data && sudo chown -R 1000:1000 ./data
docker compose up -d
```

Two alternatives:

- **Run as your own user:** add `user: "1000:1000"` (your `id -u`:`id -g`) to the service and make sure that user owns the folder.
- **Use a named volume instead of a bind mount** (`pagebin-data:/data`). Docker copies the image's ownership into a new named volume, so no `chown` is needed.

### Behind a reverse proxy

Set `TRUST_PROXY` when Traefik, Caddy, nginx or similar sits in front of Pagebin. Use `true` when only the proxy can reach the container; otherwise use the proxy's address or network CIDR (for example `172.18.0.0/16`). Without it, Pagebin sees every request as coming from the proxy's IP. The login rate limiter then treats all users as one client, so a few failed logins lock everyone out. Keep `COOKIE_SECURE=auto`: cookies get the `Secure` flag when `PUBLIC_URL` starts with `https://`.

### Configuration

All settings are environment variables, listed with comments in [`.env.example`](.env.example). Any variable `X` can also be read from a file with `X__FILE=/path` or `FILE__X=/path` (Docker secrets). Setting two forms of the same variable is an error.

| Most important                                       |                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| `PUBLIC_URL`                                         | How people reach the app. Used for links, cookies and OAuth.                   |
| `SESSION_SECRET`                                     | Required, ≥ 32 characters.                                                     |
| `DATABASE_URL`                                       | Postgres URL. Leave unset for SQLite in `DATA_DIR`.                            |
| `PAGE_ISOLATION` / `PAGES_URL`                       | See below.                                                                     |
| `TRUST_PROXY`                                        | Set when running behind a reverse proxy (`true`, hop count or CIDRs).          |
| `OIDC_*`                                             | Optional single sign-on. Redirect URI: `${PUBLIC_URL}/api/auth/oidc/callback`. |
| `SERVICE_NAME`, `SHARED_VIA_BANNER`, `DEFAULT_THEME` | Branding.                                                                      |
| `MAX_PAGE_SIZE_MB` (10), `MAX_FILES_PER_PAGE` (500)  | Upload limits.                                                                 |

### How pages are isolated

Uploaded pages run their own JavaScript. Pagebin makes sure that code can't act as the viewer.

- **`PAGE_ISOLATION=sandbox` (default).** Pages are served from the app's host with a `Content-Security-Policy: sandbox` header, so the browser gives them an anonymous origin with no access to your session. Private and password pages load their own files through a short-lived signed key (added automatically with a `<base>` tag). Pages can't read each other.
  _Limitation:_ `localStorage`, `sessionStorage`, IndexedDB and cookies throw inside pages.
- **`PAGE_ISOLATION=origin` + `PAGES_URL`.** Pages are served from a second hostname that points at the same container, so storage APIs work. Trade-off: all pages share that origin, so a malicious page could read other pages a viewer has open there. Use it for trusted teams.

The app works with or without a reverse proxy (see [Behind a reverse proxy](#behind-a-reverse-proxy)). Over plain HTTP, cookies simply aren't marked `Secure`.

---

## Claude plugin & MCP

The MCP endpoint is `PUBLIC_URL/mcp` (streamable HTTP). It offers these tools: `create_page`, `update_page`, `list_pages`, `get_page`, `delete_page`, `set_visibility` and `list_themes`.

**Install the plugin** (adds the MCP server, a `/pagebin:share` command and a page-building skill):

```bash
# 1. Point the plugin at your server
export PAGEBIN_URL=https://share.example.internal

# 2. In Claude Code
/plugin marketplace add <owner>/<repo>      # or a local path to this repo
/plugin install pagebin@pagebin
```

**Signing in.** The plugin picks the auth method for you:

- **OAuth (default).** With no token set up, run `/mcp`, pick `pagebin` and sign in through the browser. Pagebin is an OAuth 2.1 server (PKCE, dynamic client registration, the standard discovery documents).
- **API token.** Create one in Pagebin under Settings → API tokens (scopes `pages:read` + `pages:write`) and save it to `~/.config/pagebin/token`:

  ```bash
  mkdir -p ~/.config/pagebin && umask 077 && printf '%s' 'pb_...' > ~/.config/pagebin/token
  ```

  When that file exists the plugin sends the token. Delete the file to go back to OAuth.

Use a token when OAuth isn't possible: some MCP clients refuse OAuth over plain `http://` unless the host is `localhost`. Tokens work over `http` and `https`.

The token is read from a file because Claude Code doesn't pass token-like environment variables (such as `PAGEBIN_TOKEN`) to the plugin's header script. See `plugin/scripts/auth-headers.sh`.

Connectors added in claude.ai or Claude Desktop connect from Anthropic's cloud, so they can't reach an internal-only host. Claude Code connects from your own machine, so it's unaffected.

---

## Development

Requirements: Node 24, Corepack (`corepack enable`), and a GitHub token with `read:packages` for `@bernardoestrada/design-system`.

```bash
export NODE_AUTH_TOKEN=$(gh auth token)     # needs: gh auth refresh -s read:packages
yarn install
cp .env.example .env    # set SESSION_SECRET, DATA_DIR=./data, PUBLIC_URL=http://localhost:5173, CLIENT_DIR=../web/dist (paths are relative to apps/server)
yarn workspace @pagebin/web build:theme     # theme files the server reads
yarn dev                                    # API on :3000, Vite on :5173 (proxies /api, /mcp and pages)
```

| Command                                                               |                                                                                      |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `yarn build`                                                          | shared → web (Vite + page theme) → server                                            |
| `yarn lint` / `yarn typecheck`                                        | ESLint / TypeScript across workspaces                                                |
| `yarn test`                                                           | Unit tests (server tests use a temp SQLite DB; set `TEST_DATABASE_URL` for Postgres) |
| `yarn test:e2e`                                                       | Playwright smoke tests against the production build (run `yarn build` first)         |
| `yarn workspace @pagebin/server db:generate`                          | New migrations for both databases after changing `src/db/schema.*.ts`                |
| `docker build --secret id=npm_token,env=NODE_AUTH_TOKEN -t pagebin .` | Build the image                                                                      |

### Releasing

Images are built only from version tags. Pushes to `main` just run CI.

```bash
git tag v0.2.0 && git push origin v0.2.0
```

That publishes `ghcr.io/bernardoestrada/pagebin` as `0.2.0`, `0.2`, `sha-<commit>` and `latest`. Pre-release tags such as `v0.2.0-rc.1` don't move `latest`. To pin a version, use `image: ghcr.io/bernardoestrada/pagebin:0.2` in your compose file instead of `latest`.

### Project layout

```
.
├── .claude-plugin/marketplace.json   # makes this repo a Claude plugin marketplace
├── .github/workflows/                # ci.yml (lint, types, tests on SQLite+Postgres, e2e) · release.yml (GHCR, on `v*` tags)
├── apps/
│   ├── server/                       # NestJS (ESM)
│   │   ├── src/
│   │   │   ├── main.ts               # global /api prefix, middleware order, security headers
│   │   │   ├── app.module.ts         # ServeStaticModule (React app) + feature wiring
│   │   │   ├── config/               # env + X__FILE / FILE__X secrets, validation
│   │   │   ├── db/                   # Drizzle schemas (sqlite + pg), dialect switch
│   │   │   ├── storage/              # content-addressed blob storage (local disk driver)
│   │   │   ├── auth/                 # sessions, tokens, OIDC, guard (CSRF, scopes)
│   │   │   ├── permissions/          # the sharing rules (page / folder / tag grants)
│   │   │   ├── pages/                # CRUD, versions, uploads (zip, markdown), feed, pins
│   │   │   ├── organize/             # folders, tags, grants
│   │   │   ├── serving/              # serves /<slug>/…: sandbox, asset keys, password prompt
│   │   │   ├── oauth/  mcp/  tokens/  users/  themes/  meta/
│   │   └── drizzle/{sqlite,pg}/      # generated migrations, applied on start
│   └── web/                          # React 19 + Vite + design system
│       ├── src/{routes,components,lib}
│       └── scripts/build-page-theme.mjs   # builds /_theme/* from the design system
├── packages/shared/                  # zod schemas, types, reserved slugs (used by both apps)
├── plugin/                           # Claude plugin: .mcp.json, /pagebin:share, skill
├── e2e/                              # Playwright smoke tests
├── deploy/                           # ready-made compose files: sqlite, postgres, traefik
├── Dockerfile  docker-compose.yml  .env.example
└── docs/SPEC.md  DESIGN_SYSTEM.md
```

### Request routing (single process)

1. `/api/*` → Nest controllers (global prefix `api`)
2. `/mcp`, `/.well-known/oauth-*` → excluded from the prefix
3. `/<slug>/…` → `ServingService` (Express middleware ahead of the router), which serves page versions
4. `/_app/*`, `/_theme/*`, SPA routes (`/`, `/login`, `/manage/…`, …) → `@nestjs/serve-static`
5. Unknown top-level paths → the SPA's 404 page
