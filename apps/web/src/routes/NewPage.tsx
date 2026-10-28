import { Alert, Button, Tabs, useToast } from '@bernardoestrada/design-system';
import { Code, FileText, FolderUp, Trash2, Upload } from '@bernardoestrada/design-system/icons';
import type { UploadResult } from '@pagebin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type DragEvent, type FormEvent, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { SplitEditor } from '../components/CodeEditor';
import { emptyPageForm, PageFields, type PageFormValues, toPayload, useThemeFamily } from '../components/PageFields';
import { api, errorText } from '../lib/api';
import { formatBytes } from '../lib/format';
import { useMeta, useRefreshLists } from '../lib/queries';

const STARTER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My page</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.6; }
  </style>
</head>
<body>
  <h1>Hello 👋</h1>
  <p>Edit this HTML — the preview updates as you type.</p>
</body>
</html>
`;

const STARTER_MD = `# My document

Write **Markdown** here. It's rendered into a clean, themed page.

- Lists
- Tables
- \`code\`
`;

type Source = 'html' | 'markdown' | 'upload';

export interface PickedFile {
  path: string;
  file: File;
}

export function NewPage() {
  const navigate = useNavigate();
  const meta = useMeta();
  const refresh = useRefreshLists();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [source, setSource] = useState<Source>('html');
  const [htmlDoc, setHtmlDoc] = useState(STARTER_HTML);
  const [md, setMd] = useState(STARTER_MD);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [values, setValues] = useState<PageFormValues>(emptyPageForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const family = useThemeFamily(values.theme);

  const patch = (p: Partial<PageFormValues>) => setValues((v) => ({ ...v, ...p }));

  const switchSource = (s: string) => {
    setSource(s as Source);
    // Markdown pages look best with a theme; default to the instance theme unless one was picked.
    if (s === 'markdown' && !values.theme) patch({ theme: 'default' });
  };

  const publish = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const metaPayload = toPayload(values, 'create');
      let result: UploadResult;
      if (source === 'upload') {
        if (!files.length) throw new Error('Add some files first.');
        const form = new FormData();
        form.set('meta', JSON.stringify(metaPayload));
        form.set('paths', JSON.stringify(files.map((f) => f.path)));
        for (const f of files) form.append('files', f.file, f.file.name);
        result = await api<UploadResult>('/pages', { body: form });
      } else {
        result = await api<UploadResult>('/pages', { body: { ...metaPayload, ...(source === 'html' ? { html: htmlDoc } : { markdown: md }) } });
      }
      await refresh();
      qc.setQueryData(['page', result.page.slug], result.page);
      for (const w of result.warnings) toast({ variant: 'warning', title: 'Heads up', message: w, duration: 10_000 });
      toast({ variant: 'success', message: 'Page published.' });
      navigate(`/manage/${result.page.slug}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void publish(e)} className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0">
        <h1 className="mb-4 text-2xl font-bold">New page</h1>
        <Tabs
          value={source}
          onChange={switchSource}
          variant="box"
          items={[
            {
              id: 'html',
              label: (
                <span className="flex items-center gap-1.5">
                  <Code className="size-4" /> HTML
                </span>
              ),
              content: <SplitEditor value={htmlDoc} onChange={setHtmlDoc} mode="html" themeFamily={family} title={values.title} />,
            },
            {
              id: 'markdown',
              label: (
                <span className="flex items-center gap-1.5">
                  <FileText className="size-4" /> Markdown
                </span>
              ),
              content: <SplitEditor value={md} onChange={setMd} mode="markdown" themeFamily={family} title={values.title} />,
            },
            {
              id: 'upload',
              label: (
                <span className="flex items-center gap-1.5">
                  <Upload className="size-4" /> Upload
                </span>
              ),
              content: <UploadArea files={files} onChange={setFiles} maxMb={meta.data?.limits.maxPageSizeMb ?? 10} />,
            },
          ]}
        />
      </div>
      <aside className="flex flex-col gap-3 xl:sticky xl:top-20 xl:self-start">
        <div className="rounded-box border border-base-300 bg-base-100 p-4">
          <PageFields values={values} onChange={patch} mode="create" />
        </div>
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" loading={busy} wide className="w-full">
          Publish
        </Button>
      </aside>
    </form>
  );
}

/** Drag-and-drop or pick files, a folder, or a zip. Keeps folder-relative paths. */
export function UploadArea({ files, onChange, maxMb }: { files: PickedFile[]; onChange: (f: PickedFile[]) => void; maxMb: number }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const total = files.reduce((n, f) => n + f.file.size, 0);

  const add = (list: PickedFile[]) => {
    const byPath = new Map(files.map((f) => [f.path, f]));
    for (const f of list) byPath.set(f.path, f);
    onChange([...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)));
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const items = [...e.dataTransfer.items];
    const entries = items.map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
    if (entries.length) add((await Promise.all(entries.map((en) => walk(en, '')))).flat());
    else add([...e.dataTransfer.files].map((f) => ({ path: f.name, file: f })));
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => void onDrop(e)}
        className={`flex flex-col items-center gap-3 rounded-box border-2 border-dashed p-10 text-center transition ${over ? 'border-primary bg-primary/5' : 'border-base-300 bg-base-100'}`}
      >
        <FolderUp className="size-10 opacity-40" />
        <div>
          <p className="font-medium">Drop files, a folder, or a .zip</p>
          <p className="text-sm opacity-70">Needs an index.html at the top (a single HTML or Markdown file works too). Up to {maxMb} MB.</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
            Choose files
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => dirInput.current?.click()}>
            Choose folder
          </Button>
        </div>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => add([...(e.target.files ?? [])].map((f) => ({ path: f.name, file: f })))} />
        <input
          ref={dirInput}
          type="file"
          hidden
          {...({ webkitdirectory: '' } as object)}
          onChange={(e) => add([...(e.target.files ?? [])].map((f) => ({ path: f.webkitRelativePath || f.name, file: f })))}
        />
      </div>
      {files.length > 0 && (
        <div className="rounded-box border border-base-300 bg-base-100">
          <div className="flex items-center justify-between border-b border-base-300 px-4 py-2 text-sm">
            <span>
              {files.length} file{files.length === 1 ? '' : 's'} · {formatBytes(total)}
            </span>
            <button type="button" className="link text-sm" onClick={() => onChange([])}>
              Clear
            </button>
          </div>
          <ul className="max-h-72 overflow-y-auto">
            {files.map((f) => (
              <li key={f.path} className="flex items-center gap-2 px-4 py-1.5 font-mono text-xs hover:bg-base-200">
                <span className="min-w-0 flex-1 truncate">{f.path}</span>
                <span className="opacity-60">{formatBytes(f.file.size)}</span>
                <button type="button" className="btn btn-ghost btn-xs btn-square" aria-label={`Remove ${f.path}`} onClick={() => onChange(files.filter((x) => x !== f))}>
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

async function walk(entry: FileSystemEntry, prefix: string): Promise<PickedFile[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    return [{ path: prefix + entry.name, file }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // readEntries returns results in batches; keep reading until it returns none.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    children.push(...batch);
  }
  return (await Promise.all(children.map((c) => walk(c, `${prefix}${entry.name}/`)))).flat();
}
