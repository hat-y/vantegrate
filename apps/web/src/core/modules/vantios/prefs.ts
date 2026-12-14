import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { VantiosUserPrefsDto } from '@vantegrate/api-types';

/**
 * User preferences of the panel. The source of truth is `GET`/`PUT /api/ai/prefs`; localStorage
 * is the cache that makes them instant and the fallback while the backend cannot be reached.
 */
export interface VantiosPrefs {
  showSteps: boolean;
  openWithContext: boolean;
  enterSends: boolean;
  /** BCP 47 tag of the dictation language; no switch in the panel yet, kept so a PUT never drops it. */
  voiceLanguage: string;
}

export const DEFAULT_PREFS: VantiosPrefs = {
  showSteps: true,
  openWithContext: true,
  enterSends: true,
  voiceLanguage: 'es-AR',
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
      voiceLanguage: parsed.voiceLanguage ?? DEFAULT_PREFS.voiceLanguage,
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

function writeLocal(next: VantiosPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable (private mode); the preference then lasts for the session.
    cachedRaw = JSON.stringify(next);
    cached = next;
  }
  listeners.forEach((l) => l());
}

// PUTs go out one after the other so the last change a person made is the last one stored.
let queue: Promise<unknown> = Promise.resolve();

function saveRemote(next: VantiosPrefs): void {
  const body: VantiosUserPrefsDto = next;
  queue = queue
    .then(() =>
      fetch('/api/ai/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    .catch(() => undefined); // Offline or refused: the local copy keeps working.
}

export function useVantiosPrefs(): [VantiosPrefs, (patch: Partial<VantiosPrefs>) => void] {
  const prefs = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_PREFS);

  // Adopt what the server has stored for this person (their other devices), once per mount.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/ai/prefs');
        if (!res.ok) return;
        const remote = (await res.json()) as Partial<VantiosUserPrefsDto>;
        if (cancelled) return;
        writeLocal({
          showSteps: remote.showSteps ?? DEFAULT_PREFS.showSteps,
          openWithContext: remote.openWithContext ?? DEFAULT_PREFS.openWithContext,
          enterSends: remote.enterSends ?? DEFAULT_PREFS.enterSends,
          voiceLanguage: remote.voiceLanguage ?? DEFAULT_PREFS.voiceLanguage,
        });
      } catch {
        // Offline: keep the local copy.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const update = useCallback((patch: Partial<VantiosPrefs>) => {
    const next = { ...snapshot(), ...patch };
    writeLocal(next);
    saveRemote(next);
  }, []);
  return [prefs, update];
}
