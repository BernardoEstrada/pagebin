---
description: Publish a file, folder or the page you just built to Pagebin and return the link
argument-hint: "[file-or-folder] [slug] [public|unlisted|private|password]"
---

Publish to Pagebin using the `pagebin` MCP tools. Follow the `pagebin` skill.

Arguments: $ARGUMENTS

1. **What to publish**
   - If a path is given: read it. A single `.html` or `.md` file becomes the page. For a folder, include its files (it needs an `index.html`). Inline small local CSS/JS into the HTML when that keeps it to one file. Send binary assets with `encoding: "base64"`.
   - If no path is given: use the HTML page or document you produced most recently in this conversation. If there isn't one, ask what to publish.
2. **Slug:** use the given slug, or derive a short one from the title (lowercase letters, digits, dashes).
3. **Visibility:** use the given one, otherwise `private`. For `password`, ask for the password if none was given.
4. **Tags:** always include `ai`. Add `claude` and one to three topic tags (for example `report` or the project name), following the skill's Tags section.
5. Check the page against the skill's rules (relative paths, a `<title>`, storage wrapped in try/catch). Fix obvious problems before uploading and tell the user what you changed.
6. Call `create_page` with the tags. If the slug already exists and the user owns it (`get_page` shows role `owner`), confirm, then call `update_page` with a short `note` and the tags instead.
7. Reply with the URL, the visibility, the tags, and any warnings from Pagebin.
