# Design system integration

Pagebin uses [`@bernardoestrada/design-system`](https://github.com/BernardoEstrada/design-system) (GitHub Packages) for:

1. **The app UI.** Components (`Button`, `Modal`, `Tabs`, `Select`, `Dropdown`, `Toast`, …) and lucide icons come from the package.
2. **App themes.** The user picks a theme family and appearance (light / dark / system). See `apps/web/src/lib/theme.tsx` and `components/ThemeModal.tsx`.
3. **Page themes.** Uploaded pages can opt into the same themes. `apps/web/scripts/build-page-theme.mjs` produces:
   - `/_theme/pagebin.css`: daisyUI component CSS + the design system's compiled CSS (every theme) + readable typography defaults
   - `/_theme/theme.js`: sets `data-theme` to the family's light/dark variant and follows the OS setting
   - `/_theme/themes.json`: the family list, read by the server (validation, `/api/themes`, the MCP `list_themes` tool)

   A page uses a theme when its **Theme** setting is set (Pagebin injects the two tags), or when it includes them itself:

   ```html
   <link rel="stylesheet" href="/_theme/pagebin.css">
   <script src="/_theme/theme.js" data-family="navigator"></script>
   ```

## Where the package is wired in

| File | What |
|---|---|
| `apps/web/package.json` | `"@bernardoestrada/design-system": "0.2.0"` |
| `.yarnrc.yml` | `@bernardoestrada` scope → `npm.pkg.github.com`, token from `NODE_AUTH_TOKEN`; the scope is exempt from Yarn's new-release age gate (`npmPreapprovedPackages`) so same-day releases install |
| `apps/web/src/index.css` | Imports the package CSS **before** Tailwind (see note 2 below), then daisyUI with built-in themes off |
| `apps/web/src/lib/theme.tsx` | `applyTheme(family, appearance)` |
| `apps/web/scripts/build-page-theme.mjs` | Theme families from `Themes` + `applyTheme`; CSS from the `./styles` export |
| `Dockerfile` (stage 1) | `--mount=type=secret,id=npm_token,env=NODE_AUTH_TOKEN` for the install |
| `.github/workflows/*.yml` | `NODE_AUTH_TOKEN: secrets.PACKAGES_TOKEN \|\| secrets.GITHUB_TOKEN` |

**CI access:** either allow this repository under the package's *Manage Actions access* (then `GITHUB_TOKEN` works), or add a `PACKAGES_TOKEN` repository secret with `read:packages`.

## Upgrading

```bash
yarn workspace @pagebin/web add @bernardoestrada/design-system@<version>
yarn build      # also rebuilds /_theme/*
```

New theme families appear automatically (they're read from `Themes` at build time).

## Suggested design-system improvements

These came up while integrating. None of them block Pagebin.

1. **Bundle size.** `dist/index.js` bundles all of `lucide-react` (~1 MB) without `/*#__PURE__*/` markers or `"sideEffects": false`, so consumers can't tree-shake unused icons. The app's largest chunk is ~180 KB gzipped mostly because of this. Fix: mark `lucide-react` as external in the Vite lib build (consumers already have it as a dependency) and add `"sideEffects": ["*.css"]` to `package.json`.
2. **CSS layering.** `dist/index.css` contains compiled Tailwind utilities. Imported after the consumer's Tailwind, they override responsive utilities (e.g. `flex-col` beats `md:flex-row`). Pagebin imports it first as a workaround. Shipping a "themes + overrides only" stylesheet (for example a `./themes` export without utilities or preflight) would avoid this, and would also make the page theme smaller and stop it resetting page styles.
3. **Theme metadata.** `CategorizedThemes` (with display names and categories) isn't exported, so Pagebin derives names from enum keys ("Crt1990" instead of "CRT 1990"). Exporting it, or a `listThemes()` helper, would give nicer names.
4. **Exports.** `package.json` doesn't export `./package.json`, which some tools expect.
