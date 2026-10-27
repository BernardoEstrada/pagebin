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

```bash
mkdir -p secrets data
openssl rand -base64 48 > secrets/session_secret
openssl rand -base64 24 > secrets/postgres_password   # only needed for the postgres profile
cp .env.example .env                                  # set PUBLIC_URL at least

docker compose up -d                       # SQLite in ./data
# or
docker compose --profile postgres up -d    # also starts Postgres; set DATABASE_URL in .env
```

Open `PUBLIC_URL`. The first visit asks you to create the admin account (or set `ADMIN_USERNAME` / `ADMIN_PASSWORD`). After that, admins create accounts from **Admin → Users**. Each new user gets a temporary password to share, and chooses their own on first sign-in.

### Configuration

All settings are environment variables, listed with comments in [`.env.example`](.env.example). Any variable `X` can also be read from a file with `X__FILE=/path` or `FILE__X=/path` (Docker secrets). Setting two forms of the same variable is an error.

| Most important | |
|---|---|
| `PUBLIC_URL` | How people reach the app. Used for links, cookies and OAuth. |
| `SESSION_SECRET` | Required, ≥ 32 characters. |
| `DATABASE_URL` | Postgres URL. Leave unset for SQLite in `DATA_DIR`. |
| `PAGE_ISOLATION` / `PAGES_URL` | See below. |
| `TRUST_PROXY` | Set when running behind a reverse proxy (`true`, hop count or CIDRs). |
| `OIDC_*` | Optional single sign-on. Redirect URI: `${PUBLIC_URL}/api/auth/oidc/callback`. |
| `SERVICE_NAME`, `SHARED_VIA_BANNER`, `DEFAULT_THEME` | Branding. |
| `MAX_PAGE_SIZE_MB` (10), `MAX_FILES_PER_PAGE` (500) | Upload limits. |

### How pages are isolated

Uploaded pages run their own JavaScript. Pagebin makes sure that code can't act as the viewer.

- **`PAGE_ISOLATION=sandbox` (default).** Pages are served from the app's host with a `Content-Security-Policy: sandbox` header, so the browser gives them an anonymous origin with no access to your session. Private and password pages load their own files through a short-lived signed key (added automatically with a `<base>` tag). Pages can't read each other.
  *Limitation:* `localStorage`, `sessionStorage`, IndexedDB and cookies throw inside pages.
- **`PAGE_ISOLATION=origin` + `PAGES_URL`.** Pages are served from a second hostname that points at the same container, so storage APIs work. Trade-off: all pages share that origin, so a malicious page could read other pages a viewer has open there. Use it for trusted teams.

The app works with or without a reverse proxy. Over plain HTTP, cookies simply aren't marked `Secure`.

---

## Claude plugin & MCP

The MCP endpoint is `PUBLIC_URL/mcp` (streamable HTTP). It offers these tools: `create_page`, `update_page`, `list_pages`, `get_page`, `delete_page`, `set_visibility` and `list_themes`.

**Install the plugin** (adds the MCP server, a `/pagebin:share` command and a page-building skill):

```bash
# 1. Create a token in Pagebin: Settings → API tokens (scopes pages:read + pages:write)
export PAGEBIN_URL=https://share.example.internal
export PAGEBIN_TOKEN=pb_...

# 2. In Claude Code
/plugin marketplace add <owner>/<repo>      # or a local path to this repo
/plugin install pagebin@pagebin
```

**OAuth instead of a token:** Pagebin is also an OAuth 2.1 server (PKCE, dynamic client registration, the standard discovery documents). Remove the `headers` block from `plugin/.mcp.json` and Claude Code runs the sign-in flow. Caveats:

- Some MCP clients refuse OAuth over plain `http://` unless the host is `localhost`.
- Connectors added in claude.ai or Claude Desktop connect from Anthropic's cloud, so they can't reach an internal-only host. Claude Code connects from your own machine, so it's unaffected.

API tokens always work.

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

| Command | |
|---|---|
| `yarn build` | shared → web (Vite + page theme) → server |
| `yarn lint` / `yarn typecheck` | ESLint / TypeScript across workspaces |
| `yarn test` | Unit tests (server tests use a temp SQLite DB; set `TEST_DATABASE_URL` for Postgres) |
| `yarn test:e2e` | Playwright smoke tests against the production build (run `yarn build` first) |
| `yarn workspace @pagebin/server db:generate` | New migrations for both databases after changing `src/db/schema.*.ts` |
| `docker build --secret id=npm_token,env=NODE_AUTH_TOKEN -t pagebin .` | Build the image |

### Project layout

```
.
├── .claude-plugin/marketplace.json   # makes this repo a Claude plugin marketplace
├── .github/workflows/                # ci.yml (lint, types, tests on SQLite+Postgres, e2e) · release.yml (GHCR)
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
├── Dockerfile  docker-compose.yml  .env.example
└── docs/SPEC.md  DESIGN_SYSTEM.md
```

### Request routing (single process)

1. `/api/*` → Nest controllers (global prefix `api`)
2. `/mcp`, `/.well-known/oauth-*` → excluded from the prefix
3. `/<slug>/…` → `ServingService` (Express middleware ahead of the router), which serves page versions
4. `/_app/*`, `/_theme/*`, SPA routes (`/`, `/login`, `/manage/…`, …) → `@nestjs/serve-static`
5. Unknown top-level paths → the SPA's 404 page
