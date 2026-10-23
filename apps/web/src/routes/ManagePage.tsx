import {
  Alert,
  Badge,
  Button,
  Copy,
  Download,
  ExternalLink,
  Hash,
  Loading,
  Modal,
  Select,
  Star,
  Tabs,
  Trash2,
  Upload,
  Users,
  useToast,
} from '@bernardoestrada/design-system';
import type { PageDetail, UploadResult, VersionFile } from '@pagebin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AccessDialog } from '../components/AccessDialog';
import { CodeEditor, languageFor, SplitEditor } from '../components/CodeEditor';
import { ConfirmModal } from '../components/ConfirmModal';
import { folderOptions } from '../components/OrganizeDialogs';
import { VisibilityBadge } from '../components/PageCard';
import { PageFields, type PageFormValues, SlugField, toPayload, useThemeFamily } from '../components/PageFields';
import { api, errorText } from '../lib/api';
import { formatBytes, framePageUrl, timeAgo } from '../lib/format';
import { fetchFile, keys, useFolders, useMe, useMeta, usePage, usePageAccess, useRefreshLists, useTags, useVersionFiles } from '../lib/queries';
import { NotFoundPage } from './NotFoundPage';
import { type PickedFile, UploadArea } from './NewPage';

export function ManagePage() {
  const { slug = '', tab = 'preview' } = useParams();
  const navigate = useNavigate();
  const page = usePage(slug);

  if (page.isLoading) {
    return (
      <div className="grid place-items-center py-24">
        <Loading size="lg" />
      </div>
    );
  }
  if (!page.data) return <NotFoundPage />;
  const p = page.data;
  const isOwner = p.role === 'owner';

  const items = [
    { id: 'preview', label: 'Preview', content: <PreviewTab page={p} /> },
    ...(isOwner ? [{ id: 'edit', label: 'Edit', content: <EditTab page={p} /> }] : []),
    { id: 'versions', label: `Versions (${p.versions.length})`, content: <VersionsTab page={p} /> },
    ...(isOwner ? [{ id: 'settings', label: 'Settings', content: <SettingsTab page={p} /> }] : []),
    ...(isOwner ? [{ id: 'access', label: 'Access', content: <AccessTab page={p} /> }] : []),
  ];
  const active = items.some((i) => i.id === tab) ? tab : 'preview';

  return (
    <div className="flex flex-col gap-4">
      <Header page={p} />
      <Tabs items={items} value={active} onChange={(id) => navigate(`/manage/${slug}/${id === 'preview' ? '' : id}`, { replace: true })} variant="border" />
    </div>
  );
}

function Header({ page }: { page: PageDetail }) {
  const { toast } = useToast();
  const copy = async () => {
    await navigator.clipboard.writeText(page.url).catch(() => undefined);
    toast({ variant: 'success', message: 'Link copied.' });
  };
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="truncate text-2xl font-bold">{page.title}</h1>
          <VisibilityBadge visibility={page.visibility} />
          {page.role && <Badge variant="ghost" size="sm">{page.role === 'owner' ? 'Owner' : 'Viewer'}</Badge>}
        </div>
        {page.description && <p className="mt-1 max-w-3xl text-sm opacity-75">{page.description}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <code className="truncate rounded bg-base-200 px-2 py-0.5">{page.url}</code>
          {page.tags.map((t) => (
            <Link key={t.id} to={`/tags/${t.id}`} className="badge badge-sm badge-outline">
              #{t.name}
            </Link>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="size-4" /> Copy link
        </Button>
        <a className="btn btn-sm btn-outline" href={`/api/pages/${page.slug}/versions/default/zip`}>
          <Download className="size-4" /> Zip
        </a>
        <a className="btn btn-sm btn-primary" href={page.url} target="_blank" rel="noopener">
          <ExternalLink className="size-4" /> Open
        </a>
      </div>
    </div>
  );
}

function PreviewTab({ page }: { page: PageDetail }) {
  const meta = useMeta();
  const [width, setWidth] = useState<'100%' | '768px' | '390px'>('100%');
  return (
    <div className="flex flex-col gap-2">
      <div className="join self-end">
        {(['100%', '768px', '390px'] as const).map((w) => (
          <button key={w} type="button" className={`btn join-item btn-xs ${width === w ? 'btn-active' : ''}`} onClick={() => setWidth(w)}>
            {w === '100%' ? 'Desktop' : w === '768px' ? 'Tablet' : 'Phone'}
          </button>
        ))}
      </div>
      <div className="flex justify-center overflow-hidden rounded-box border border-base-300 bg-base-300">
        <iframe
          src={framePageUrl(meta.data, page)}
          title={page.title}
          style={{ width }}
          className="h-[75vh] max-w-full bg-white"
          sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
        />
      </div>
    </div>
  );
}

const isTextFile = (f: VersionFile) => /^(text\/|application\/(javascript|json|xml)|image\/svg)/.test(f.contentType);

function EditTab({ page }: { page: PageDetail }) {
  const hash = page.defaultVersionHash;
  const files = useVersionFiles(page.slug, hash);
  if (!hash) return <Alert variant="warning">This page has no default version.</Alert>;
  if (files.isLoading || !files.data) return <Loading />;
  const list = files.data.files;
  const isMarkdown = list.some((f) => f.path === 'index.md') && list.length === 2;
  if (isMarkdown) return <SingleFileEditor page={page} hash={hash} path="index.md" mode="markdown" />;
  if (list.length === 1 && list[0]!.path === 'index.html') return <SingleFileEditor page={page} hash={hash} path="index.html" mode="html" />;
  return <MultiFileEditor page={page} hash={hash} files={list} />;
}

function useSaveVersion(page: PageDetail) {
  const qc = useQueryClient();
  const refresh = useRefreshLists();
  const { toast } = useToast();
  return async (body: Record<string, unknown> | FormData) => {
    const result = await api<UploadResult>(`/pages/${page.slug}/versions`, { body });
    await qc.invalidateQueries({ queryKey: keys.page(page.slug) });
    await qc.invalidateQueries({ queryKey: ['files', page.slug] });
    await refresh();
    for (const w of result.warnings) toast({ variant: 'warning', title: 'Heads up', message: w, duration: 10_000 });
    toast({ variant: result.created ? 'success' : 'info', message: result.created ? `Saved version ${result.version.hash}.` : 'No changes — that content already exists as a version.' });
    return result;
  };
}

function SingleFileEditor({ page, hash, path, mode }: { page: PageDetail; hash: string; path: string; mode: 'html' | 'markdown' }) {
  const [value, setValue] = useState<string | null>(null);
  const [original, setOriginal] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const family = useThemeFamily(page.theme ?? '');
  const save = useSaveVersion(page);

  useEffect(() => {
    fetchFile(page.slug, hash, path).then(
      (f) => {
        setValue(f.content);
        setOriginal(f.content);
      },
      (err) => setError(errorText(err)),
    );
  }, [page.slug, hash, path]);

  if (value === null) return error ? <Alert variant="error">{error}</Alert> : <Loading />;
  const dirty = value !== original;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save(mode === 'markdown' ? { markdown: value, note: note || undefined } : { baseHash: hash, files: [{ path, content: value }], note: note || undefined });
      setOriginal(value);
      setNote('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
      <SplitEditor value={value} onChange={setValue} mode={mode} themeFamily={family} title={page.title} />
      <SaveBar note={note} setNote={setNote} busy={busy} dirty={dirty} error={error} />
    </form>
  );
}

function SaveBar({ note, setNote, busy, dirty, error }: { note: string; setNote: (v: string) => void; busy: boolean; dirty: boolean; error: string | null }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input className="input input-sm flex-1" placeholder="What changed? (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      <Button type="submit" size="sm" loading={busy} disabled={!dirty}>
        Save as new version
      </Button>
      {error && <span className="text-sm text-error">{error}</span>}
    </div>
  );
}

function MultiFileEditor({ page, hash, files }: { page: PageDetail; hash: string; files: VersionFile[] }) {
  const [selected, setSelected] = useState<string>(files.find((f) => f.path === 'index.html')?.path ?? files[0]!.path);
  const [contents, setContents] = useState<Record<string, string>>({});
  const [originals, setOriginals] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useSaveVersion(page);
  const file = files.find((f) => f.path === selected);

  useEffect(() => {
    if (!file || !isTextFile(file) || selected in originals) return;
    fetchFile(page.slug, hash, selected).then(
      (f) => {
        setOriginals((o) => ({ ...o, [selected]: f.content }));
        setContents((c) => ({ ...c, [selected]: f.content }));
      },
      (err) => setError(errorText(err)),
    );
  }, [selected, file, page.slug, hash, originals]);

  const changed = Object.keys(contents).filter((p) => contents[p] !== originals[p]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save({ baseHash: hash, files: changed.map((path) => ({ path, content: contents[path] })), note: note || undefined });
      setOriginals((o) => ({ ...o, ...Object.fromEntries(changed.map((p) => [p, contents[p]!])) }));
      setNote('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
      <div className="grid h-[70vh] min-h-[420px] overflow-hidden rounded-box border border-base-300 md:grid-cols-[240px_minmax(0,1fr)]">
        <ul className="menu menu-sm max-h-48 w-full flex-nowrap overflow-y-auto border-b border-base-300 bg-base-100 md:max-h-none md:border-r md:border-b-0">
          {files.map((f) => (
            <li key={f.path}>
              <button type="button" className={selected === f.path ? 'menu-active' : undefined} onClick={() => setSelected(f.path)} disabled={!isTextFile(f)}>
                <span className="truncate font-mono">{f.path}</span>
                {changed.includes(f.path) && <span className="badge badge-xs badge-warning">edited</span>}
              </button>
            </li>
          ))}
        </ul>
        <div className="min-h-0">
          {file && isTextFile(file) ? (
            selected in contents ? (
              <CodeEditor value={contents[selected]!} onChange={(v) => setContents((c) => ({ ...c, [selected]: v }))} language={languageFor(selected)} />
            ) : (
              <div className="grid h-full place-items-center">
                <Loading />
              </div>
            )
          ) : (
            <div className="grid h-full place-items-center text-sm opacity-60">Binary file — replace it by uploading a new version.</div>
          )}
        </div>
      </div>
      <SaveBar note={note} setNote={setNote} busy={busy} dirty={changed.length > 0} error={error} />
    </form>
  );
}

function VersionsTab({ page }: { page: PageDetail }) {
  const isOwner = page.role === 'owner';
  const qc = useQueryClient();
  const { toast } = useToast();
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>, message: string) => {
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.page(page.slug) });
      toast({ variant: 'success', message });
    } catch (err) {
      toast({ variant: 'error', message: errorText(err) });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {isOwner && (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setUploading(true)}>
            <Upload className="size-4" /> Upload new version
          </Button>
        </div>
      )}
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table">
          <thead>
            <tr>
              <th>Version</th>
              <th>Note</th>
              <th className="hidden md:table-cell">By</th>
              <th>When</th>
              <th className="hidden sm:table-cell">Size</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {page.versions.map((v) => (
              <tr key={v.id} className={v.isDefault ? 'bg-primary/5' : undefined}>
                <td>
                  <div className="flex items-center gap-2">
                    <code className="font-mono text-sm">{v.hash}</code>
                    {v.isDefault && <Badge size="xs">default</Badge>}
                  </div>
                </td>
                <td className="max-w-xs truncate text-sm">{v.note ?? <span className="opacity-40">—</span>}</td>
                <td className="hidden text-sm md:table-cell">{v.createdBy?.displayName ?? '—'}</td>
                <td className="whitespace-nowrap text-sm" title={new Date(v.createdAt).toLocaleString()}>
                  {timeAgo(v.createdAt)}
                </td>
                <td className="hidden whitespace-nowrap text-sm sm:table-cell">
                  {formatBytes(v.totalSize)} · {v.fileCount} file{v.fileCount === 1 ? '' : 's'}
                </td>
                <td>
                  <div className="flex justify-end gap-1">
                    <a className="btn btn-ghost btn-xs" href={v.url} target="_blank" rel="noopener" title="Open this version">
                      <ExternalLink className="size-3.5" />
                    </a>
                    <a className="btn btn-ghost btn-xs" href={`/api/pages/${page.slug}/versions/${v.hash}/zip`} title="Download zip">
                      <Download className="size-3.5" />
                    </a>
                    {isOwner && !v.isDefault && (
                      <>
                        <button type="button" className="btn btn-ghost btn-xs" title="Make default" onClick={() => void act(() => api(`/pages/${page.slug}/versions/${v.hash}/default`, { method: 'POST' }), `Version ${v.hash} is now the default.`)}>
                          <Star className="size-3.5" />
                        </button>
                        <button type="button" className="btn btn-ghost btn-xs" title="Delete version" onClick={() => setDeleting(v.hash)}>
                          <Trash2 className="size-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs opacity-60">
        <code>{page.url}</code> shows the default version. Each version also has its own permanent URL.
      </p>
      <UploadVersionModal page={page} open={uploading} onClose={() => setUploading(false)} />
      <ConfirmModal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete version ${deleting}?`}
        confirmLabel="Delete version"
        danger
        onConfirm={() => act(() => api(`/pages/${page.slug}/versions/${deleting}`, { method: 'DELETE' }), 'Version deleted.')}
      >
        Its URL stops working. This can't be undone.
      </ConfirmModal>
    </div>
  );
}

function UploadVersionModal({ page, open, onClose }: { page: PageDetail; open: boolean; onClose: () => void }) {
  const meta = useMeta();
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [note, setNote] = useState('');
  const [makeDefault, setMakeDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useSaveVersion(page);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set('meta', JSON.stringify({ note: note || undefined, makeDefault }));
      form.set('paths', JSON.stringify(files.map((f) => f.path)));
      for (const f of files) form.append('files', f.file, f.file.name);
      await save(form);
      setFiles([]);
      setNote('');
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Upload new version"
      className="max-w-2xl"
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!files.length} onClick={() => void submit()}>
            Upload
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <UploadArea files={files} onChange={setFiles} maxMb={meta.data?.limits.maxPageSizeMb ?? 10} />
        <input className="input w-full" placeholder="What changed? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="checkbox checkbox-sm" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
          Make it the default version
        </label>
        {error && <Alert variant="error">{error}</Alert>}
      </div>
    </Modal>
  );
}

function SettingsTab({ page }: { page: PageDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresh = useRefreshLists();
  const { toast } = useToast();
  const initial: PageFormValues = useMemo(
    () => ({
      slug: page.slug,
      title: page.title,
      description: page.description ?? '',
      visibility: page.visibility,
      password: '',
      folderId: page.folderId ?? '',
      tagIds: page.tags.map((t) => t.id),
      theme: page.theme ?? '',
      banner: page.banner,
      ogTitle: page.ogTitle ?? '',
      ogDescription: page.ogDescription ?? '',
      ogImagePath: page.ogImagePath ?? '',
    }),
    [page],
  );
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'delete' | 'duplicate' | null>(null);
  useEffect(() => setValues(initial), [initial]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const updated = await api<PageDetail>(`/pages/${page.slug}`, { method: 'PATCH', body: toPayload(values, 'edit') });
      qc.setQueryData(keys.page(updated.slug), updated);
      await refresh();
      toast({ variant: 'success', message: 'Settings saved.' });
      if (updated.slug !== page.slug) navigate(`/manage/${updated.slug}/settings`, { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,560px)_minmax(0,1fr)]">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4">
        <PageFields values={values} onChange={(p) => setValues((v) => ({ ...v, ...p }))} mode="edit" hasPassword={page.visibility === 'password'} originalSlug={page.slug} />
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" loading={busy} className="self-start">
          Save settings
        </Button>
      </form>
      <div className="flex flex-col gap-4">
        <OrganizeCard page={page} />
        <div className="rounded-box border border-base-300 bg-base-100 p-4">
          <h3 className="mb-3 font-semibold">More</h3>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog('duplicate')}>
              <Copy className="size-4" /> Duplicate
            </Button>
            <Button size="sm" variant="outline" className="btn-error" onClick={() => setDialog('delete')}>
              <Trash2 className="size-4" /> Delete page
            </Button>
          </div>
        </div>
      </div>
      <DuplicateModal page={page} open={dialog === 'duplicate'} onClose={() => setDialog(null)} />
      <ConfirmModal
        open={dialog === 'delete'}
        onClose={() => setDialog(null)}
        title={`Delete “${page.title}”?`}
        confirmLabel="Delete page"
        danger
        onConfirm={async () => {
          await api(`/pages/${page.slug}`, { method: 'DELETE' });
          await refresh();
          toast({ variant: 'success', message: 'Page deleted.' });
          navigate('/');
        }}
      >
        All {page.versions.length} version{page.versions.length === 1 ? '' : 's'} and their URLs are removed. This can't be undone.
      </ConfirmModal>
    </div>
  );
}

function OrganizeCard({ page }: { page: PageDetail }) {
  const folders = useFolders();
  const tags = useTags();
  const qc = useQueryClient();
  const refresh = useRefreshLists();
  const { toast } = useToast();
  const ownedFolders = folderOptions((folders.data ?? []).filter((f) => f.role === 'owner'), folders.data ?? []);
  const currentFolder = folders.data?.find((f) => f.id === page.folderId);
  const addableTags = (tags.data ?? []).filter((t) => t.role === 'owner' && !page.tags.some((pt) => pt.id === t.id));

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.page(page.slug) });
      await refresh();
    } catch (err) {
      toast({ variant: 'error', message: errorText(err) });
    }
  };

  return (
    <div className="rounded-box border border-base-300 bg-base-100 p-4">
      <h3 className="mb-1 font-semibold">Folder & tags</h3>
      <p className="mb-3 text-xs opacity-70">People with access to a folder or tag can see every page in it. You need to own the folder or tag to add pages.</p>
      <Select
        label="Folder"
        size="sm"
        value={page.folderId ?? ''}
        onChange={(e) => void run(() => api(`/pages/${page.slug}/folder`, { method: 'PUT', body: { folderId: e.target.value || null } }))}
        className="w-full"
      >
        <option value="">No folder</option>
        {currentFolder && !ownedFolders.some((o) => o.value === currentFolder.id) && <option value={currentFolder.id}>{currentFolder.name}</option>}
        {ownedFolders.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {page.tags.map((t) => (
          <span key={t.id} className="badge badge-outline gap-1">
            <Hash className="size-3" />
            {t.name}
            <button type="button" aria-label={`Remove tag ${t.name}`} className="ml-0.5 opacity-60 hover:opacity-100" onClick={() => void run(() => api(`/pages/${page.slug}/tags/${t.id}`, { method: 'DELETE' }))}>
              ×
            </button>
          </span>
        ))}
        {addableTags.length > 0 && (
          <select
            className="select select-xs w-auto"
            value=""
            aria-label="Add tag"
            onChange={(e) => e.target.value && void run(() => api(`/pages/${page.slug}/tags/${e.target.value}`, { method: 'PUT' }))}
          >
            <option value="">+ Add tag</option>
            {addableTags.map((t) => (
              <option key={t.id} value={t.id}>
                #{t.name}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

function DuplicateModal({ page, open, onClose }: { page: PageDetail; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const refresh = useRefreshLists();
  const [slug, setSlug] = useState(`${page.slug}-copy`.slice(0, 64));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const copy = await api<PageDetail>(`/pages/${page.slug}/duplicate`, { body: { slug } });
      await refresh();
      onClose();
      navigate(`/manage/${copy.slug}/settings`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Duplicate page">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
        <p className="text-sm opacity-70">Copies the default version into a new page you own. Sharing settings are not copied.</p>
        <SlugField value={slug} onChange={setSlug} />
        {error && <p className="text-sm text-error">{error}</p>}
        <div className="modal-action">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Duplicate
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function AccessTab({ page }: { page: PageDetail }) {
  const access = usePageAccess(page.slug);
  const me = useMe();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm opacity-75">
          {page.visibility === 'public'
            ? 'Anyone can open this page. Owners listed here can edit it.'
            : page.visibility === 'private'
              ? 'Only the people below can open this page.'
              : 'Anyone with the link can open it; people below see it in their feed (and skip the password).'}
        </p>
        <Button size="sm" onClick={() => setOpen(true)}>
          <Users className="size-4" /> Share
        </Button>
      </div>
      {access.data && (
        <ul className="divide-y divide-base-300 rounded-box border border-base-300 bg-base-100">
          {access.data.direct.map((g) => (
            <li key={g.id} className="flex items-center justify-between px-4 py-2 text-sm">
              <span>
                {g.user ? g.user.displayName : g.pendingEmail}
                {g.user?.id === me.data?.id && <span className="opacity-50"> (you)</span>}
                {!g.user && <span className="opacity-50"> — invited</span>}
              </span>
              <Badge size="sm" variant={g.role === 'owner' ? 'primary' : 'ghost'}>
                {g.role === 'owner' ? 'Owner' : 'Viewer'}
              </Badge>
            </li>
          ))}
          {access.data.inherited.map((g, i) => (
            <li key={`i${i}`} className="flex items-center justify-between px-4 py-2 text-sm">
              <span>
                {g.user.displayName}{' '}
                <span className="opacity-50">
                  via {g.via.type} {g.via.type === 'tag' ? `#${g.via.name}` : g.via.name}
                </span>
              </span>
              <Badge size="sm" variant={g.role === 'owner' ? 'primary' : 'ghost'}>
                {g.role === 'owner' ? 'Owner' : 'Viewer'}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <AccessDialog open={open} onClose={() => setOpen(false)} resourceType="page" resourceId={page.id} resourceName={page.title} pageSlug={page.slug} />
    </div>
  );
}
