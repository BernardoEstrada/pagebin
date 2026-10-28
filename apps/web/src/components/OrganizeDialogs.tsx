import { Button, ColorPicker, Input, Modal, Select, useToast } from '@bernardoestrada/design-system';
import { IconPicker } from '@bernardoestrada/design-system/icon-picker';
import type { FolderNode, TagNode } from '@pagebin/shared';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../lib/api';
import { useFolders, useRefreshLists } from '../lib/queries';
import { TagBadge } from './TagIcon';

/** Creates a folder (folder undefined) or renames/moves one. */
export function FolderDialog({
  open,
  onClose,
  parentId,
  folder,
}: {
  open: boolean;
  onClose: () => void;
  parentId?: string | null;
  folder?: FolderNode;
}) {
  const folders = useFolders();
  const refresh = useRefreshLists();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [parent, setParent] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(folder?.name ?? '');
    setParent(folder ? (folder.parentId ?? '') : (parentId ?? ''));
    setError(null);
  }, [open, folder, parentId]);

  // Folders you own, minus the folder itself and its descendants (can't move into yourself).
  const options = useMemo(() => {
    const all = folders.data ?? [];
    const blocked = new Set<string>();
    if (folder) {
      blocked.add(folder.id);
      let grew = true;
      while (grew) {
        grew = false;
        for (const f of all) {
          if (f.parentId && blocked.has(f.parentId) && !blocked.has(f.id)) {
            blocked.add(f.id);
            grew = true;
          }
        }
      }
    }
    return folderOptions(all.filter((f) => f.role === 'owner' && !blocked.has(f.id)), all);
  }, [folders.data, folder]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (folder) {
        await api(`/folders/${folder.id}`, { method: 'PATCH', body: { name, parentId: parent || null } });
      } else {
        await api('/folders', { body: { name, parentId: parent || null } });
      }
      await refresh();
      toast({ variant: 'success', message: folder ? 'Folder updated.' : `Folder "${name}" created.` });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={folder ? 'Edit folder' : 'New folder'}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus className="w-full" />
        <Select label="Inside" value={parent} onChange={(e) => setParent(e.target.value)} className="w-full">
          <option value="">Top level</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
        {error && <p className="text-sm text-error">{error}</p>}
        <div className="modal-action">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {folder ? 'Save' : 'Create'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** "Parent / Child" labels for a folder select. */
export function folderOptions(list: FolderNode[], all: FolderNode[] = list): Array<{ value: string; label: string }> {
  const byId = new Map(all.map((f) => [f.id, f]));
  const pathOf = (f: FolderNode): string => {
    const parts = [f.name];
    let cur = f.parentId ? byId.get(f.parentId) : undefined;
    while (cur) {
      parts.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return parts.join(' / ');
  };
  return list.map((f) => ({ value: f.id, label: pathOf(f) })).sort((a, b) => a.label.localeCompare(b.label));
}

export function TagDialog({ open, onClose, tag }: { open: boolean; onClose: () => void; tag?: TagNode }) {
  const refresh = useRefreshLists();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [color, setColor] = useState<string | null>(null);
  const [icon, setIcon] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(tag?.name ?? '');
    setColor(tag?.color ?? null);
    setIcon(tag?.icon ?? null);
    setError(null);
  }, [open, tag]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { name, color, icon };
      if (tag) await api(`/tags/${tag.id}`, { method: 'PATCH', body });
      else await api('/tags', { body });
      await refresh();
      toast({ variant: 'success', message: tag ? 'Tag updated.' : `Tag "${name}" created.` });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={tag ? 'Edit tag' : 'New tag'}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={50} autoFocus className="w-full" />
        <IconPicker label="Icon" placeholder="Default (#)" value={icon} onChange={setIcon} color={color} colorPicker={false} />
        <ColorPicker label="Color" value={color} onChange={setColor} allowNone />
        <div className="flex items-center gap-2 text-sm">
          <span className="opacity-60">Preview</span>
          <TagBadge tag={{ id: tag?.id ?? 'new', name: name.trim() || 'tag', color, icon }} size="md" as="span" />
        </div>
        {error && <p className="text-sm text-error">{error}</p>}
        <div className="modal-action">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            {tag ? 'Save' : 'Create'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
