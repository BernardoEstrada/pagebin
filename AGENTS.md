# Agent guide

Instructions for AI coding agents (Claude Code, Codex, Cursor, …) working on Pagebin. Read this first, then the doc that matches your task.

## What this is

Pagebin is a self-hosted app for sharing static pages. Users upload HTML (one file, a folder or a zip) or write Markdown, and the page is served at `https://host/<slug>/`. Agents publish pages through a built-in MCP server.

Everything runs as **one Docker container with one Node process**: NestJS serves the API (`/api`), the MCP endpoint (`/mcp`), the React app and every uploaded page.

## Where to look

| Need                                                                   | Read                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------- |
| Product rules: visibility, permissions, serving, isolation, data model | `docs/SPEC.md` (the source of truth for behavior) |
| Setup, configuration, deployment, release                              | `README.md`                                       |
| How the UI uses `@bernardoestrada/design-system`                       | `DESIGN_SYSTEM.md`                                |
| Claude plugin (MCP config, `/pagebin:share`, skill)                    | `plugin/`, README "Claude plugin & MCP"           |

`docs/SPEC.md` §13.3 (project tree) and §15 (early decisions) are partly out of date. When the spec and the code disagree on structure, trust the code and the README's "Project layout", and fix the spec.

## Layout

```
apps/server/src/     NestJS (ESM). One folder per feature:
  auth/ oauth/ tokens/ users/   sign-in, sessions, OIDC, API tokens, OAuth 2.1 server for MCP clients
  pages/                        CRUD, versions, uploads (zip, markdown), feed, pins
  organize/                     folders, tags, grants
  permissions/                  the sharing rules
  serving/                      serves /<slug>/… (sandbox CSP, asset keys, password prompt)
  mcp/mcp.tools.ts              every MCP tool
  db/schema.{sqlite,pg}.ts      Drizzle schemas, one per dialect
apps/server/drizzle/{sqlite,pg}/  generated migrations, applied on start
apps/web/src/        React 19 + Vite: routes/, components/, lib/ (api client, queries, theme)
packages/shared/     zod schemas, types, constants, slug rules: shared by server and web
plugin/              Claude plugin, published through .claude-plugin/marketplace.json
e2e/                 Playwright smoke tests (run against the production build)
deploy/              example compose files (sqlite, postgres, traefik)
```

## Setup

Node 24, Yarn 4 through Corepack. The design system comes from GitHub Packages, so installs need a token:

```bash
corepack enable
export NODE_AUTH_TOKEN=$(gh auth token)     # needs read:packages
yarn install
cp .env.example .env                        # see README "Development" for the values
yarn workspace @pagebin/web build:theme     # theme files the server reads at startup
yarn dev                                    # API on :3000, Vite on :5173
```

If `yarn install` fails with a 401 on `@bernardoestrada/*`, the token is missing or lacks `read:packages`. Ask the user; don't work around it.

## Checks

Run these before saying a change is done. CI runs the same steps (`.github/workflows/ci.yml`).

```bash
yarn lint
yarn typecheck
yarn test          # unit tests; server tests use a temp SQLite DB
yarn build && yarn test:e2e    # when you touch serving, auth, uploads, MCP or the UI flows
```

Server tests also run on Postgres in CI. If you change queries or schemas, run them there too: `TEST_DATABASE_URL=postgres://… yarn workspace @pagebin/server test`.

Tests sit next to the code (`*.test.ts`). `apps/server/src/test/helpers.ts` wires the real services against a throwaway database. Use it rather than mocking services.

## Rules that are easy to miss

- **Two databases.** Every schema change goes in both `db/schema.sqlite.ts` and `db/schema.pg.ts`, then `yarn workspace @pagebin/server db:generate` creates migrations for both. Commit the generated files. Never edit an existing migration.
- **Shared contracts.** Request and response shapes are zod schemas in `packages/shared`. Change them there, then use them in the server and web app. `yarn build`/`typecheck` rebuild `shared` first; if types look stale, run `yarn workspace @pagebin/shared build`.
- **Same feature, several surfaces.** A page feature usually touches the API, the MCP tools (`mcp/mcp.tools.ts`) and the web UI. If agents should use it, also update `plugin/skills/pagebin/SKILL.md` and `plugin/commands/share.md`.
- **Page slugs are top-level paths.** A new top-level route must be added to `RESERVED_SLUGS` in `packages/shared/src/constants.ts`, and a new React route to `SPA_ROUTE_PREFIXES` there too (`app.module.ts` builds the SPA routing from it). Otherwise the path is treated as a page slug. See "Request routing" in the README.
- **Security-sensitive code:** `permissions/`, `serving/`, `auth/`, `oauth/`, upload handling in `pages/`. Pages are untrusted HTML; keep the sandbox CSP, asset keys and zip-slip/size checks intact, and add tests for any rule you change. The permission rules are specified in `docs/SPEC.md` §5.
- **Design system first.** Build UI from `@bernardoestrada/design-system` components and icons (`/icons` entry point). Its CSS is imported before Tailwind on purpose (see `DESIGN_SYSTEM.md`).
- **Secrets.** Never commit `.env`, `data/` or tokens. Config values can also come from files (`X__FILE`); see `apps/server/src/config/`.

## Claude plugin

- Claude Code runs installed plugins from a cache (`~/.claude/plugins/cache/…`), not from this repo. **Bump `version` in `plugin/.claude-plugin/plugin.json` whenever you change anything under `plugin/`**, or users keep the old copy. One bump per release is enough: if the current version hasn't been pushed to `main` yet, don't bump it again.
- Auth: OAuth by default. `plugin/scripts/auth-headers.sh` (a `headersHelper`) sends the token in `~/.config/pagebin/token` when that file exists. Don't go back to a static `headers.Authorization`: any static Authorization header, even an empty one, disables Claude Code's OAuth fallback, and Claude Code doesn't expand token-like env vars (such as `PAGEBIN_TOKEN`) in plugin configs.
- Published pages must be tagged `ai` (the skill and `/pagebin:share` say so). Keep that rule when editing them.
- Check plugin changes with `claude plugin validate ./plugin`.

## Git and releases

- Branch off `main` for changes; `main` must stay releasable.
- Commit messages: a short imperative subject (prefix with the area when helpful, such as `Plugin:` or `Tags:`), a blank line, then a few lines or bullets on what changed and why.
- Images are built only from `v*` tags (`git tag v0.2.0 && git push origin v0.2.0`). Pushes to `main` just run CI. Don't tag or push unless the user asks.

## Writing style

User-facing text, docs and code comments use plain, short sentences. Comments say why, not what. Match the tone of the README.
