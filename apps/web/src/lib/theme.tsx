import { Appearance, applyTheme } from '@bernardoestrada/design-system';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

/**
 * App theme state. Themes come from @bernardoestrada/design-system: a theme "family" (e.g. navigator)
 * plus an appearance (light / dark / system). The choice is a per-browser preference.
 */
const STORAGE_KEY = 'pagebin.theme';

interface ThemeState {
  family: string | null;
  appearance: Appearance;
  setFamily: (family: string) => void;
  setAppearance: (appearance: Appearance) => void;
}

const ThemeContext = createContext<ThemeState | null>(null);

function readStored(): { family: string | null; appearance: Appearance } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const v = JSON.parse(raw) as { family?: string; appearance?: Appearance };
      return { family: v.family ?? null, appearance: v.appearance ?? Appearance.SYSTEM };
    }
  } catch {
    // Storage blocked or corrupt: fall back to defaults.
  }
  return { family: null, appearance: Appearance.SYSTEM };
}

export function ThemeProvider({ defaultFamily, children }: { defaultFamily: string; children: ReactNode }) {
  const [state, setState] = useState(readStored);
  const family = state.family ?? defaultFamily;

  useEffect(() => {
    const apply = () => applyTheme(family, state.appearance);
    apply();
    if (state.appearance !== Appearance.SYSTEM) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [family, state.appearance]);

  const save = useCallback((next: { family: string | null; appearance: Appearance }) => {
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Not persisted; the choice still applies for this visit.
    }
  }, []);

  return (
    <ThemeContext.Provider
      value={{
        family,
        appearance: state.appearance,
        setFamily: (f) => save({ ...state, family: f }),
        setAppearance: (a) => save({ ...state, appearance: a }),
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
