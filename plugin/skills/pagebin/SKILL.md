---
name: pagebin
description: Use when the user wants to publish, share, host or update an HTML page, report, dashboard, slide deck, prototype or Markdown document on their Pagebin server (self-hosted page sharing), or asks for a shareable link to something you built. Covers building pages that work when served by Pagebin, choosing visibility, themes and link previews, and using the pagebin MCP tools.
---

# Publishing pages with Pagebin

Pagebin hosts static pages (HTML/CSS/JS, multi-file sites, or Markdown) at `<PAGEBIN_URL>/<slug>/`. You talk to it through the `pagebin` MCP server.

## Tools

| Tool | Use it to |
|---|---|
| `create_page` | Publish a new page: `slug`, `title`, `tags`, and one of `html`, `markdown` or `files`. |
| `update_page` | Upload a new version of a page you own (`note` describes the change). Old versions stay available. |
| `get_page` | Read a page's metadata, versions and source before editing it. |
| `list_pages` | Find pages (search, folder, tag, mine/shared/pinned). |
| `set_visibility` | Change who can open a page. |
| `delete_page` | Delete a page and all versions. Only when the user explicitly asks. |
| `list_themes` | See design-system themes a page can use. |

## Build pages that work on Pagebin

1. **Prefer one self-contained `index.html`.** Inline CSS and JS. Use `files` only when assets are large or numerous (images: base64 with `encoding: "base64"`).
2. **Relative paths only.** `src="app.js"`, never `src="/app.js"`: pages live under `/<slug>/`, so root-absolute paths break. Pagebin warns when it sees them.
3. **Browser storage may throw.** Pagebin usually runs pages in a browser sandbox, where `localStorage`, `sessionStorage`, IndexedDB and `document.cookie` raise errors. Wrap them in `try/catch` and keep the page working without them.
4. **No server code.** Pages are static. External APIs are fine if they allow CORS from any origin (sandboxed pages have an opaque origin).
5. **Always set a `<title>`**, and pass a meaningful `title` and `description` to the tool.
6. **Mobile-friendly:** include `<meta name="viewport" content="width=device-width, initial-scale=1">`.

## Themes (optional)

Pagebin can style pages with the user's design system (DaisyUI-based). Call `list_themes`, then either:

- pass `theme: "<family-id>"` (or `"default"`) to `create_page`/`update_page`, and Pagebin injects the stylesheet; or
- add the returned snippet to `<head>` yourself.

Themed pages can use DaisyUI classes (`btn btn-primary`, `card`, `badge`, `table`, `alert`, `stat`, …) and CSS variables such as `var(--color-primary)`, `var(--color-base-100)` and `var(--color-base-content)`. Colors follow the viewer's light/dark setting. Suggest a theme when the user hasn't styled the page themselves; skip it when they have a specific design. Markdown pages get the default theme automatically.

## Visibility

Default to **`private`** unless the user says otherwise.

- `public`: anyone, listed in the public feed. Only when the user clearly wants it public.
- `unlisted`: anyone with the link.
- `private`: only people the user shares it with in Pagebin.
- `password`: anyone with the link and the password (needs `password`).

## Tags

Always pass `tags` to `create_page`, and always include **`ai`** so people can tell the page was made by an agent. You can add:

- `claude`, to say which agent made it;
- one to three topic tags, such as `report`, `dashboard`, `prototype` or the project name.

Use short lowercase names. Tags that don't exist yet are created, so reuse names the user already has (see the tags on pages from `list_pages`) rather than near-duplicates. If the user names tags, use those (still including `ai`).

`update_page` adds the tags you pass and never removes any, so pass `tags: ["ai"]` when updating a page that doesn't have it yet.

## Link previews

For public or unlisted pages, pass `ogTitle` and `ogDescription` so links look good in chat apps.

## Updating

To change an existing page, use `update_page` (it keeps history) rather than creating a new slug. Call `get_page` first if you need the current source. If `create_page` fails because the slug is taken and the user owns it, ask whether to update it instead.

## Finish

Always give the user the returned **URL**, and mention any **warnings** Pagebin returned.
