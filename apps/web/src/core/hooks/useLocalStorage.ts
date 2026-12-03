'use client';

import { useState, useEffect } from 'react';

/**
 * `useLocalStorage<T>(key, initial)` — state that mirrors `window.localStorage`.
 *
 * Reads on first client render via `useEffect` (avoids SSR `localStorage is
 * not defined` errors). Writes on every change after hydration completes.
 *
 * Failure modes handled:
 * - `localStorage` unavailable (SSR, privacy mode) — falls back to in-memory
 *   state only; persists for the lifetime of the tab.
 * - JSON parse error on read — falls back to `initial`.
 * - Quota exceeded or setItem disabled — silently ignores (the user sees the
 *   value, just doesn't survive reload).
 *
 * Hydration race: the FIRST render uses `initial`; a second render happens
 * after the effect runs and replaces it with the stored value. For forms,
 * this means the input briefly shows `initial` then jumps to the stored
 * value.
 */
export function useLocalStorage<T>(
  key: string,
  initial: T,
): [T, (v: T | ((prev: T) => T)) => void, boolean] {
  const [value, setValue] = useState<T>(initial);
  const [hydrated, setHydrated] = useState(false);

  // Read once on mount.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        setValue(JSON.parse(raw) as T);
      }
    } catch {
      // localStorage unavailable or JSON parse error — keep `initial`.
    } finally {
      setHydrated(true);
    }
    // key is the only dep; `initial` is intentionally captured once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Write on every change after hydration.
  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Quota exceeded, private mode, or storage disabled — fail silent.
    }
  }, [key, value, hydrated]);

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
  const [value, setValue] = useState<string>(initial);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) {
        setValue(raw);
      }
    } catch {
      // localStorage unavailable — keep initial.
    } finally {
      setHydrated(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // fail silent
    }
  }, [key, value, hydrated]);

  return [value, setValue, hydrated];
}
