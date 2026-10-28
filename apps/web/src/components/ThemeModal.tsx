import { Appearance, Modal } from '@bernardoestrada/design-system';
import { Monitor, Moon, Sun } from '@bernardoestrada/design-system/icons';
import { useThemes } from '../lib/queries';
import { useTheme } from '../lib/theme';

/** Picks the app theme (a design-system family + light/dark/system). Stored per browser. */
export function ThemeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const themes = useThemes();
  const theme = useTheme();
  const families = themes.data?.families ?? [];

  return (
    <Modal open={open} onClose={onClose} title="Theme" className="max-w-2xl">
      <div className="flex flex-col gap-4">
        <div className="join" role="radiogroup" aria-label="Appearance">
          {[
            { id: Appearance.SYSTEM, label: 'System', icon: Monitor },
            { id: Appearance.LIGHT, label: 'Light', icon: Sun },
            { id: Appearance.DARK, label: 'Dark', icon: Moon },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={theme.appearance === id}
              className={`btn join-item btn-sm ${theme.appearance === id ? 'btn-primary' : ''}`}
              onClick={() => theme.setAppearance(id)}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </div>
        {!families.length && <p className="text-sm opacity-70">Theme list unavailable (the web app hasn't been built on the server yet).</p>}
        <div className="grid max-h-[55vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
          {families.map((f) => {
            const preview = f.dark ?? f.light ?? undefined;
            const selected = theme.family === f.id;
            return (
              <button
                key={f.id}
                type="button"
                data-theme={preview}
                onClick={() => theme.setFamily(f.id)}
                className={`rounded-box border-2 bg-base-100 p-3 text-left text-base-content transition ${selected ? 'border-primary' : 'border-base-300 hover:border-base-content/30'}`}
                aria-pressed={selected}
              >
                <div className="mb-2 flex gap-1">
                  {['bg-primary', 'bg-secondary', 'bg-accent', 'bg-neutral'].map((c) => (
                    <span key={c} className={`h-4 flex-1 rounded ${c}`} />
                  ))}
                </div>
                <div className="text-sm font-medium">{f.name}</div>
                <div className="text-xs opacity-60">{f.light && f.dark ? 'Light & dark' : f.dark ? 'Dark only' : 'Light only'}</div>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
