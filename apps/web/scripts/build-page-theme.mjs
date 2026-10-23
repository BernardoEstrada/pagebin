// Builds the theme bundle uploaded pages can opt into, from @bernardoestrada/design-system:
//   dist/_theme/pagebin.css  – DaisyUI component styles + every design-system theme
//   dist/_theme/theme.js     – picks the light/dark variant of a theme family (follows the OS setting)
//   dist/_theme/themes.json  – the family list (read by the server for validation, the API and MCP)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Appearance, applyTheme, Themes } from '@bernardoestrada/design-system';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'dist', '_theme');
mkdirSync(out, { recursive: true });

// ---------- families ----------
// The package exports the Themes enum and applyTheme(); applyTheme reports the concrete
// data-theme id for each appearance plus which appearances a family really has.
const silence = console.warn;
console.warn = () => {};
const families = Object.entries(Themes).map(([key, id]) => {
  const light = applyTheme(id, Appearance.LIGHT);
  const dark = applyTheme(id, Appearance.DARK);
  const available = light.availableAppearances;
  return {
    id,
    name: key
      .toLowerCase()
      .split('_')
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' '),
    light: available.includes(Appearance.LIGHT) ? light.themeId : null,
    dark: available.includes(Appearance.DARK) ? dark.themeId : null,
  };
});
console.warn = silence;
writeFileSync(join(out, 'themes.json'), JSON.stringify({ families }, null, 2));

// ---------- CSS ----------
// Prebuilt DaisyUI component CSS (a useful subset for documents and small apps) + the design
// system's compiled CSS, which carries every theme and the per-theme component overrides.
const daisyDir = dirname(require.resolve('daisyui/package.json'));
const components = [
  'alert', 'avatar', 'badge', 'breadcrumbs', 'button', 'card', 'checkbox', 'collapse', 'divider', 'dropdown',
  'fieldset', 'footer', 'hero', 'indicator', 'input', 'join', 'kbd', 'label', 'link', 'list', 'loading', 'menu',
  'mockup', 'modal', 'navbar', 'progress', 'radialprogress', 'radio', 'range', 'select', 'skeleton', 'stack', 'stat',
  'status', 'steps', 'tab', 'table', 'textarea', 'timeline', 'toggle', 'tooltip',
];
const parts = [`/* Pagebin page theme — generated from @bernardoestrada/design-system + daisyUI. */`];
for (const name of components) {
  try {
    parts.push(readFileSync(join(daisyDir, 'components', `${name}.css`), 'utf8'));
  } catch {
    // Component not present in this daisyUI version; skip it.
  }
}
parts.push(readFileSync(require.resolve('@bernardoestrada/design-system/styles'), 'utf8'));
// Sensible document defaults so a themed page looks right without extra CSS.
// The design-system CSS includes Tailwind's reset (preflight), which flattens headings and lists.
// Restore readable document defaults at zero specificity so page styles always win.
parts.push(`html[data-theme]{background:var(--color-base-100);color:var(--color-base-content)}
:where(html[data-pagebin-theme]) :where(h1){font-size:2.1em;font-weight:700;line-height:1.2;margin:.67em 0}
:where(html[data-pagebin-theme]) :where(h2){font-size:1.55em;font-weight:700;line-height:1.25;margin:.83em 0 .5em}
:where(html[data-pagebin-theme]) :where(h3){font-size:1.25em;font-weight:600;margin:1em 0 .5em}
:where(html[data-pagebin-theme]) :where(h4,h5,h6){font-weight:600;margin:1em 0 .5em}
:where(html[data-pagebin-theme]) :where(p,blockquote,pre,table,figure){margin:0 0 1em}
:where(html[data-pagebin-theme]) :where(ul){list-style:disc;padding-left:1.5em;margin:0 0 1em}
:where(html[data-pagebin-theme]) :where(ol){list-style:decimal;padding-left:1.5em;margin:0 0 1em}
:where(html[data-pagebin-theme]) :where(a:not([class])){color:var(--color-primary);text-decoration:underline}
:where(html[data-pagebin-theme]) :where(code,kbd,pre){font-family:ui-monospace,SFMono-Regular,Menlo,monospace}`);
writeFileSync(join(out, 'pagebin.css'), parts.join('\n'));

// ---------- theme.js ----------
const map = Object.fromEntries(families.map((f) => [f.id, [f.light, f.dark]]));
const js = `/* Pagebin theme loader. Usage: <script src="/_theme/theme.js" data-family="navigator"></script> */
(function () {
  var families = ${JSON.stringify(map)};
  var script = document.currentScript;
  var family = (script && script.getAttribute('data-family')) || ${JSON.stringify(families[0]?.id ?? 'navigator')};
  var root = document.documentElement;
  if (root.hasAttribute('data-theme') && !root.hasAttribute('data-pagebin-theme')) return; // page chose its own
  var pair = families[family] || families[${JSON.stringify(families[0]?.id ?? 'navigator')}];
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function apply() {
    var dark = mq ? mq.matches : false;
    var id = (dark ? pair[1] || pair[0] : pair[0] || pair[1]);
    root.setAttribute('data-theme', id);
    root.setAttribute('data-pagebin-theme', family);
  }
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
})();
`;
writeFileSync(join(out, 'theme.js'), js);

const kb = (s) => `${Math.round(Buffer.byteLength(s) / 1024)} KB`;
console.log(`page theme: ${families.length} families, pagebin.css ${kb(parts.join('\n'))}, theme.js ${kb(js)}`);
