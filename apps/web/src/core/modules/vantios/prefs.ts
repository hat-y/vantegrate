import { useCallback, useSyncExternalStore } from 'react';

/** User preferences of the panel. Kept in localStorage until the backend persists them (T8). */
export interface VantiosPrefs {
  showSteps: boolean;
  openWithContext: boolean;
  enterSends: boolean;
}

export const DEFAULT_PREFS: VantiosPrefs = {
  showSteps: true,
  openWithContext: true,
  enterSends: true,
};

export const PREFS_KEY = 'vantios-prefs';

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: VantiosPrefs = DEFAULT_PREFS;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(PREFS_KEY);
  } catch {
    return null;
  }
}

function snapshot(): VantiosPrefs {
  const raw = readRaw();
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const parsed = (raw ? JSON.parse(raw) : {}) as Partial<VantiosPrefs>;
    cached = {
      showSteps: parsed.showSteps ?? DEFAULT_PREFS.showSteps,
      openWithContext: parsed.openWithContext ?? DEFAULT_PREFS.openWithContext,
      enterSends: parsed.enterSends ?? DEFAULT_PREFS.enterSends,
    };
  } catch {
    cached = DEFAULT_PREFS;
  }
  return cached;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === PREFS_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useVantiosPrefs(): [VantiosPrefs, (patch: Partial<VantiosPrefs>) => void] {
  const prefs = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_PREFS);
  const update = useCallback((patch: Partial<VantiosPrefs>) => {
    const next = { ...snapshot(), ...patch };
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // Storage can be unavailable (private mode); the preference then lasts for the session.
      cachedRaw = JSON.stringify(next);
      cached = next;
    }
    listeners.forEach((l) => l());
  }, []);
  return [prefs, update];
}
