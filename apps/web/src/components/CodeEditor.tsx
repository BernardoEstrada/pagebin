import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { markdown } from '@codemirror/lang-markdown';
import { oneDark } from '@codemirror/theme-one-dark';
import CodeMirror from '@uiw/react-codemirror';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';

export type EditorLanguage = 'html' | 'markdown' | 'css' | 'javascript' | 'text';

export function languageFor(path: string): EditorLanguage {
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(md|markdown)$/i.test(path)) return 'markdown';
  if (/\.css$/i.test(path)) return 'css';
  if (/\.(m?js|json|ts)$/i.test(path)) return 'javascript';
  return 'text';
}

function usePrefersDark() {
  const [dark, setDark] = useState(() => document.documentElement.getAttribute('data-theme')?.includes('dark') ?? false);
  useEffect(() => {
    const read = () => {
      const scheme = getComputedStyle(document.documentElement).colorScheme;
      setDark(scheme.includes('dark'));
    };
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

export function CodeEditor({ value, onChange, language, readOnly = false }: { value: string; onChange?: (v: string) => void; language: EditorLanguage; readOnly?: boolean }) {
  const dark = usePrefersDark();
  const extensions = useMemo(() => {
    switch (language) {
      case 'html':
        return [html()];
      case 'markdown':
        return [markdown()];
      case 'css':
        return [css()];
      case 'javascript':
        return [javascript()];
      default:
        return [];
    }
  }, [language]);
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme={dark ? oneDark : 'light'}
      readOnly={readOnly}
      height="100%"
      className="h-full"
      basicSetup={{ highlightActiveLine: !readOnly }}
    />
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Inserts the page-theme tags so the preview matches what Pagebin will serve. */
export function withTheme(doc: string, family: string | null): string {
  if (!family) return doc;
  const tags = `<link rel="stylesheet" href="/_theme/pagebin.css"><script src="/_theme/theme.js" data-family="${family}"></script>`;
  const m = /<head(\s[^>]*)?>/i.exec(doc);
  return m ? doc.slice(0, m.index + m[0].length) + tags + doc.slice(m.index + m[0].length) : tags + doc;
}

/**
 * Renders a draft in a sandboxed frame. /_preview is served with a sandbox CSP and simply
 * document.write()s whatever HTML it is sent, so drafts run exactly like published pages.
 */
export function LivePreview({ source, mode, themeFamily, title }: { source: string; mode: 'html' | 'markdown'; themeFamily: string | null; title?: string }) {
  const debounced = useDebounced(source, 400);
  const [doc, setDoc] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let cancelled = false;
    const render = async () => {
      const htmlDoc =
        mode === 'markdown'
          ? (await api<{ html: string }>('/pages/render-markdown', { body: { markdown: debounced, title } }).catch(() => ({ html: '' }))).html
          : debounced;
      if (!cancelled) {
        setDoc(withTheme(htmlDoc, themeFamily));
        setFrameKey((k) => k + 1);
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [debounced, mode, themeFamily, title]);

  return (
    <iframe
      key={frameKey}
      ref={frame}
      src="/_preview"
      title="Live preview"
      className="h-full w-full bg-white"
      sandbox="allow-scripts allow-forms allow-modals allow-popups"
      onLoad={() => frame.current?.contentWindow?.postMessage({ type: 'pagebin-preview', html: doc }, '*')}
    />
  );
}

/** Editor on the left, live preview on the right (stacked on small screens). */
export function SplitEditor({
  value,
  onChange,
  mode,
  themeFamily,
  title,
}: {
  value: string;
  onChange: (v: string) => void;
  mode: 'html' | 'markdown';
  themeFamily: string | null;
  title?: string;
}) {
  return (
    <div className="grid h-[70vh] min-h-[420px] grid-rows-2 overflow-hidden rounded-box border border-base-300 lg:grid-cols-2 lg:grid-rows-1">
      <div className="min-h-0 overflow-hidden border-b border-base-300 lg:border-r lg:border-b-0">
        <CodeEditor value={value} onChange={onChange} language={mode} />
      </div>
      <div className="min-h-0">
        <LivePreview source={value} mode={mode} themeFamily={themeFamily} title={title} />
      </div>
    </div>
  );
}
