/** Pure helpers for rewriting served HTML. Kept free of framework code so they're easy to unit test. */

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON for embedding inside an inline <script>: can't close the tag or start a comment. */
export const scriptJson = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export interface Injection {
  /** Rewrites relative URLs (used to carry the asset key). Placed first in <head>. */
  baseHref?: string;
  /** Extra markup for <head> (theme, link-preview tags). Goes before the page's own head content so the page can override it. */
  head?: string;
  /** Extra markup appended before </body> (banner). */
  body?: string;
}

export function injectHtml(html: string, inj: Injection): string {
  const headParts: string[] = [];
  if (inj.baseHref) headParts.push(`<base href="${escapeHtml(inj.baseHref)}">`, ANCHOR_FIX_SCRIPT);
  if (inj.head) headParts.push(inj.head);
  let out = html;

  if (headParts.length) {
    const head = headParts.join('');
    const headTag = /<head(\s[^>]*)?>/i.exec(out);
    if (headTag) {
      const at = headTag.index + headTag[0].length;
      out = out.slice(0, at) + head + out.slice(at);
    } else {
      const htmlTag = /<html(\s[^>]*)?>/i.exec(out);
      if (htmlTag) {
        const at = htmlTag.index + htmlTag[0].length;
        out = `${out.slice(0, at)}<head>${head}</head>${out.slice(at)}`;
      } else {
        const doctype = /^\s*<!doctype[^>]*>/i.exec(out);
        const at = doctype ? doctype[0].length : 0;
        out = `${out.slice(0, at)}${head}${out.slice(at)}`;
      }
    }
  }

  if (inj.body) {
    const close = out.toLowerCase().lastIndexOf('</body>');
    out = close >= 0 ? out.slice(0, close) + inj.body + out.slice(close) : out + inj.body;
  }
  return out;
}

/**
 * With a <base> tag, "#section" links would resolve against the base URL and reload the page.
 * This keeps in-page anchors scrolling in place.
 */
export const ANCHOR_FIX_SCRIPT = `<script>(function(){document.addEventListener('click',function(e){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;var a=e.target&&e.target.closest?e.target.closest('a[href^="#"]'):null;if(!a||a.target)return;e.preventDefault();var id=decodeURIComponent(a.getAttribute('href').slice(1));var el=id?(document.getElementById(id)||document.getElementsByName(id)[0]):null;if(el)el.scrollIntoView();else if(!id)window.scrollTo(0,0);try{history.replaceState(history.state,'','#'+id)}catch(_){}},false);})();</script>`;

export function ogTags(meta: { title: string; description?: string | null; imageUrl?: string | null; url: string; siteName: string }): string {
  const tags = [
    ['og:title', meta.title],
    ['og:type', 'website'],
    ['og:url', meta.url],
    ['og:site_name', meta.siteName],
    meta.description ? ['og:description', meta.description] : null,
    meta.imageUrl ? ['og:image', meta.imageUrl] : null,
  ].filter((t): t is string[] => !!t);
  return (
    tags.map(([p, c]) => `<meta property="${p}" content="${escapeHtml(c!)}">`).join('') +
    `<meta name="twitter:card" content="${meta.imageUrl ? 'summary_large_image' : 'summary'}">`
  );
}

export function themeTags(base: string, family: string): string {
  return `<link rel="stylesheet" href="${escapeHtml(base)}/pagebin.css"><script src="${escapeHtml(base)}/theme.js" data-family="${escapeHtml(family)}"></script>`;
}

export function bannerScript(label: string, href: string): string {
  return `<script>(function(){try{var h=document.createElement('pagebin-banner');var s=h.attachShadow({mode:'closed'});var a=document.createElement('a');a.href=${scriptJson(href)};a.target='_blank';a.rel='noopener';a.textContent=${scriptJson(label)};var st=document.createElement('style');st.textContent='a{position:fixed;right:12px;bottom:12px;z-index:2147483647;font:500 12px/1 system-ui,-apple-system,sans-serif;padding:7px 11px;border-radius:999px;background:rgba(17,17,17,.78);color:#fff;text-decoration:none;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);box-shadow:0 2px 8px rgba(0,0,0,.2)}a:hover{background:rgba(17,17,17,.92)}';s.appendChild(st);s.appendChild(a);(document.body||document.documentElement).appendChild(h);}catch(_){}})();</script>`;
}

/** Removes the one-time grant parameter from the address bar (origin mode). */
export const CLEAN_GRANT_SCRIPT = `<script>(function(){try{var u=new URL(location.href);if(u.searchParams.has('__pb_grant')){u.searchParams.delete('__pb_grant');history.replaceState(history.state,'',u.pathname+u.search+u.hash)}}catch(_){}})();</script>`;

// ---------- server-rendered pages (password prompt, notices) ----------

export function shellPage(opts: { serviceName: string; title: string; body: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta property="og:title" content="${escapeHtml(opts.serviceName)} — protected page">
<title>${escapeHtml(opts.title)} · ${escapeHtml(opts.serviceName)}</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f6f7; --card: #fff; --fg: #1d1d1f; --muted: #6b6b70; --line: #dcdce0; --accent: #4f46e5; }
  @media (prefers-color-scheme: dark) { :root { --bg: #111114; --card: #1c1c21; --fg: #f2f2f4; --muted: #a0a0a8; --line: #33333a; --accent: #8b85ff; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--fg);
    font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 380px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 28px; }
  h1 { font-size: 1.15rem; margin: 0 0 6px; }
  p { margin: 0 0 18px; color: var(--muted); }
  label { display: block; font-size: 0.85rem; margin-bottom: 6px; }
  input { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; font: inherit; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  button, .btn { display: inline-block; width: 100%; margin-top: 14px; padding: 10px 12px; border: 0; border-radius: 8px; background: var(--accent); color: #fff;
    font: inherit; font-weight: 600; cursor: pointer; text-align: center; text-decoration: none; }
  .error { color: #d33; font-size: 0.9rem; margin: 10px 0 0; }
  .alt { margin-top: 16px; font-size: 0.85rem; text-align: center; }
  .alt a { color: var(--accent); }
  footer { margin-top: 18px; font-size: 0.75rem; color: var(--muted); text-align: center; }
</style>
</head>
<body>
<main>
${opts.body}
<footer>${escapeHtml(opts.serviceName)}</footer>
</main>
</body>
</html>`;
}

export function passwordPage(opts: { serviceName: string; title: string; action: string; next: string; error?: string; loginUrl?: string }): string {
  return shellPage({
    serviceName: opts.serviceName,
    title: 'Password required',
    body: `<h1>${escapeHtml(opts.title)}</h1>
<p>This page is password protected.</p>
<form method="post" action="${escapeHtml(opts.action)}">
<input type="hidden" name="next" value="${escapeHtml(opts.next)}">
<label for="pw">Password</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
${opts.error ? `<p class="error" role="alert">${escapeHtml(opts.error)}</p>` : ''}
<button type="submit">Open page</button>
</form>
${opts.loginUrl ? `<div class="alt">Have access? <a href="${escapeHtml(opts.loginUrl)}">Sign in</a></div>` : ''}`,
  });
}

export function noticePage(opts: { serviceName: string; title: string; message: string; action?: { label: string; href: string } }): string {
  return shellPage({
    serviceName: opts.serviceName,
    title: opts.title,
    body: `<h1>${escapeHtml(opts.title)}</h1><p>${escapeHtml(opts.message)}</p>${
      opts.action ? `<a class="btn" href="${escapeHtml(opts.action.href)}">${escapeHtml(opts.action.label)}</a>` : ''
    }`,
  });
}
