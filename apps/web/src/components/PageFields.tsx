import { Input, Radio, Select, Textarea } from '@bernardoestrada/design-system';
import { type BannerMode, slugify, validateSlug, type Visibility, VISIBILITIES } from '@pagebin/shared';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { visibilityHelp, visibilityLabel } from '../lib/format';
import { useFolders, useMeta, useTags, useThemes } from '../lib/queries';
import { folderOptions } from './OrganizeDialogs';
import { TagIcon } from './TagIcon';

export interface PageFormValues {
  slug: string;
  title: string;
  description: string;
  visibility: Visibility;
  password: string;
  folderId: string;
  tagIds: string[];
  theme: string;
  banner: BannerMode;
  ogTitle: string;
  ogDescription: string;
  ogImagePath: string;
}

export const emptyPageForm: PageFormValues = {
  slug: '',
  title: '',
  description: '',
  visibility: 'private',
  password: '',
  folderId: '',
  tagIds: [],
  theme: '',
  banner: 'inherit',
  ogTitle: '',
  ogDescription: '',
  ogImagePath: '',
};

/** Resolves the theme select value ("" = none, "default" = instance default) to a family id for previews. */
export function useThemeFamily(theme: string): string | null {
  const meta = useMeta();
  if (!theme) return null;
  return theme === 'default' ? (meta.data?.defaultTheme ?? null) : theme;
}

export function SlugField({ value, onChange, original }: { value: string; onChange: (v: string) => void; original?: string }) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!value || value === original) {
      setStatus(null);
      return;
    }
    const local = validateSlug(value);
    if (local) {
      setStatus({ ok: false, text: local });
      return;
    }
    const t = setTimeout(() => {
      api<{ available: boolean; reason: string | null }>('/pages/check-slug', { query: { slug: value } }).then(
        (r) => setStatus(r.available ? { ok: true, text: 'Available' } : { ok: false, text: r.reason ?? 'Not available' }),
        () => setStatus(null),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [value, original]);

  return (
    <fieldset className="fieldset">
      <label className="fieldset-label" htmlFor="slug">
        URL name
      </label>
      <label className="input w-full">
        <span className="opacity-50">/</span>
        <input id="slug" value={value} onChange={(e) => onChange(e.target.value.toLowerCase())} required maxLength={64} spellCheck={false} />
        <span className="opacity-50">/</span>
      </label>
      {status && <p className={`fieldset-label ${status.ok ? 'text-success' : 'text-error'}`}>{status.text}</p>}
    </fieldset>
  );
}

/** Metadata fields shared by "New page" and page settings. */
export function PageFields({
  values,
  onChange,
  mode,
  hasPassword = false,
  originalSlug,
}: {
  values: PageFormValues;
  onChange: (patch: Partial<PageFormValues>) => void;
  mode: 'create' | 'edit';
  hasPassword?: boolean;
  originalSlug?: string;
}) {
  const folders = useFolders();
  const tags = useTags();
  const themes = useThemes();
  const meta = useMeta();
  const [slugTouched, setSlugTouched] = useState(mode === 'edit');
  const ownedFolders = folderOptions((folders.data ?? []).filter((f) => f.role === 'owner'), folders.data ?? []);
  const ownedTags = (tags.data ?? []).filter((t) => t.role === 'owner');

  return (
    <div className="flex flex-col gap-1">
      <Input
        label="Title"
        value={values.title}
        required
        maxLength={200}
        className="w-full"
        onChange={(e) => {
          const title = e.target.value;
          onChange(slugTouched ? { title } : { title, slug: slugify(title) });
        }}
      />
      <SlugField
        value={values.slug}
        original={originalSlug}
        onChange={(slug) => {
          setSlugTouched(true);
          onChange({ slug });
        }}
      />
      {mode === 'edit' && originalSlug && values.slug !== originalSlug && (
        <p className="text-xs text-warning">Changing the URL name breaks links to the old one.</p>
      )}
      <Textarea label="Description" value={values.description} onChange={(e) => onChange({ description: e.target.value })} rows={2} maxLength={2000} className="w-full" />

      <fieldset className="fieldset">
        <legend className="fieldset-legend">Who can open it</legend>
        <div className="flex flex-col gap-2">
          {VISIBILITIES.map((v) => (
            <label key={v} className="flex cursor-pointer items-start gap-3 rounded-box border border-base-300 p-2.5 has-checked:border-primary">
              <Radio name="visibility" size="sm" className="mt-0.5" checked={values.visibility === v} onChange={() => onChange({ visibility: v })} />
              <span>
                <span className="block text-sm font-medium">{visibilityLabel[v]}</span>
                <span className="block text-xs opacity-70">{visibilityHelp[v]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {values.visibility === 'password' && (
        <Input
          label={hasPassword ? 'New password (leave empty to keep the current one)' : 'Password'}
          type="password"
          autoComplete="new-password"
          value={values.password}
          required={!hasPassword}
          onChange={(e) => onChange({ password: e.target.value })}
          className="w-full"
        />
      )}

      {mode === 'create' && (
        <>
          <Select label="Folder" value={values.folderId} onChange={(e) => onChange({ folderId: e.target.value })} className="w-full" hint={ownedFolders.length ? undefined : 'Only folders you own are listed.'}>
            <option value="">No folder</option>
            {ownedFolders.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {ownedTags.length > 0 && (
            <fieldset className="fieldset">
              <legend className="fieldset-legend">Tags</legend>
              <div className="flex flex-wrap gap-1.5">
                {ownedTags.map((t) => {
                  const on = values.tagIds.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={on}
                      className={`badge cursor-pointer gap-1 ${on ? 'badge-primary' : 'badge-outline'}`}
                      onClick={() => onChange({ tagIds: on ? values.tagIds.filter((x) => x !== t.id) : [...values.tagIds, t.id] })}
                    >
                      <TagIcon tag={on ? { icon: t.icon, color: null } : t} className="size-3" />
                      {t.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}
        </>
      )}

      <Select
        label="Theme"
        value={values.theme}
        onChange={(e) => onChange({ theme: e.target.value })}
        className="w-full"
        hint="Adds design-system styles to the page (DaisyUI classes and colors follow light/dark mode)."
      >
        <option value="">None — page styles only</option>
        <option value="default">Instance default ({meta.data?.defaultTheme})</option>
        {themes.data?.families.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </Select>

      <Select
        label="“Shared via” badge"
        value={values.banner}
        onChange={(e) => onChange({ banner: e.target.value as BannerMode })}
        className="w-full"
        options={[
          { value: 'inherit', label: `Default (${meta.data?.sharedViaBanner ? 'shown' : 'hidden'})` },
          { value: 'on', label: 'Show' },
          { value: 'off', label: 'Hide' },
        ]}
      />

      <details className="collapse-arrow collapse mt-2 border border-base-300">
        <summary className="collapse-title text-sm font-medium">Link preview</summary>
        <div className="collapse-content flex flex-col gap-1">
          <p className="text-xs opacity-70">Shown when the link is pasted in chat apps. Only used for public and unlisted pages.</p>
          <Input label="Preview title" value={values.ogTitle} onChange={(e) => onChange({ ogTitle: e.target.value })} placeholder={values.title} className="w-full" />
          <Textarea label="Preview description" value={values.ogDescription} onChange={(e) => onChange({ ogDescription: e.target.value })} rows={2} className="w-full" />
          <Input label="Preview image (path inside the page)" value={values.ogImagePath} onChange={(e) => onChange({ ogImagePath: e.target.value })} placeholder="img/cover.png" className="w-full" />
        </div>
      </details>
    </div>
  );
}

/** Converts form values to the API payload. */
export function toPayload(v: PageFormValues, mode: 'create' | 'edit') {
  const base = {
    slug: v.slug,
    title: v.title,
    description: v.description,
    visibility: v.visibility,
    ...(v.visibility === 'password' && v.password ? { password: v.password } : {}),
    theme: v.theme || null,
    banner: v.banner,
    ogTitle: v.ogTitle || null,
    ogDescription: v.ogDescription || null,
    ogImagePath: v.ogImagePath || null,
  };
  return mode === 'create' ? { ...base, folderId: v.folderId || null, tagIds: v.tagIds } : base;
}
