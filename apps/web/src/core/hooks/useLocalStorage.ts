'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

/**
 * Tiny external store over `window.localStorage`.
 *
 * - Cross-tab sync: the browser `storage` event.
 * - Same-tab sync: every write goes through `writeRaw`, which notifies
 *   all subscribers (the `storage` event does not fire in the writing tab).
 * - `localStorage` unavailable / quota exceeded: the raw value is kept in
 *   `memory` so the value still lives for the lifetime of the tab.
 */
const listeners = new Set<() => void>();
const memory = new Map<string, string>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    // A null key means `localStorage.clear()` in another tab.
    if (event.key === null) memory.clear();
    else memory.delete(event.key);
    onChange();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
  };
}

function readRaw(key: string): string | null {
  const mem = memory.get(key);
  if (mem !== undefined) return mem;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, raw: string): void {
  try {
    window.localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    // Quota exceeded, private mode, or storage disabled — keep in memory.
    memory.set(key, raw);
  }
  listeners.forEach((l) => l());
}

const subscribeNoop = () => () => {};

/** `false` during SSR and hydration, `true` once running on the client. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}

function useStoredRaw(key: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => readRaw(key),
    () => null,
  );
}

/**
 * `useLocalStorage<T>(key, initial)` — state backed by `window.localStorage`
 * through `useSyncExternalStore`.
 *
 * The server snapshot (SSR and the hydration render) is `initial`; the client
 * then shows the stored value. Writes happen in the setter, and other tabs
 * (via the `storage` event) and other hook instances in the same tab stay in
 * sync.
 *
 * Failure modes handled:
 * - `localStorage` unavailable — in-memory for the lifetime of the tab.
 * - JSON parse error on read — falls back to `initial`.
 * - Quota exceeded or setItem disabled — kept in memory, silently.
 */
export function useLocalStorage<T>(
  key: string,
  initial: T,
): [T, (v: T | ((prev: T) => T)) => void, boolean] {
  const hydrated = useHydrated();
  const raw = useStoredRaw(key);
  const initialRef = useRef(initial);
  useLayoutEffect(() => {
    initialRef.current = initial;
  }, [initial]);

  const value = useMemo<T>(() => {
    if (raw === null) return initial;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return initial;
    }
    // `initial` is only a fallback; a new literal each render must not
    // produce a new value while the stored raw string is unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw]);

  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      let prev = initialRef.current;
      const current = readRaw(key);
      if (current !== null) {
        try {
          prev = JSON.parse(current) as T;
        } catch {
          // keep initial
        }
      }
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      writeRaw(key, JSON.stringify(resolved));
    },
    [key],
  );

  return [value, setValue, hydrated];
}

/**
 * `useLocalStorageString(key, initial)` — same as `useLocalStorage` but
 * stores the value as a raw string (no JSON encoding). Useful for free-text
 * fields (prompt, schemaHint) where JSON encoding adds overhead and escape
 * noise when inspecting localStorage manually.
 */
export function useLocalStorageString(
  key: string,
  initial: string,
): [string, (v: string | ((prev: string) => string)) => void, boolean] {
  const hydrated = useHydrated();
  const raw = useStoredRaw(key);
  const initialRef = useRef(initial);
  useLayoutEffect(() => {
    initialRef.current = initial;
  }, [initial]);

  const setValue = useCallback(
    (next: string | ((prev: string) => string)) => {
      const prev = readRaw(key) ?? initialRef.current;
      writeRaw(key, typeof next === 'function' ? next(prev) : next);
    },
    [key],
  );

  return [raw ?? initial, setValue, hydrated];
}
