'use client';

/**
 * useLauncherNavigation.ts — client hook that hydrates the launcher from
 * GET /api/objects and merges the dynamic tail with the static built-in nav.
 *
 * REQ-DYN-001: hydrates from /api/objects on mount, merges with static nav.
 * REQ-DYN-007: ≤ 30 s TTL cache with explicit refresh().
 * REQ-DYN-008: disabled objects removed on next cache window.
 *
 * Failure mode: returns static-only nav with error set (resilient — no throw).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { NavApp } from '@/core/navigation/types';
import { customNavigation } from '@/custom/navigation/customNavigation';
import {
  mergeCustomObjectsIntoNav,
  type ObjectLike,
} from '@/core/components/navigation/mergeNav';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LauncherNavigationState {
  apps: NavApp[];
  isLoading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TTL_MS = 30_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal unwrapper that handles both { items: [...] } and flat [...] */
function unwrapItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { items?: unknown[] };
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useLauncherNavigation(): LauncherNavigationState {
  const [apps, setApps] = useState<NavApp[]>(() =>
    mergeCustomObjectsIntoNav(customNavigation(), [], Date.now()),
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const cachedAtRef = useRef(0);
  const cacheRef = useRef<NavApp[] | null>(null);
  const fetchingRef = useRef(false);

  const fetchNav = useCallback(async (): Promise<void> => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    setIsLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/objects');
      if (!res.ok) {
        throw new Error(`/api/objects returned ${res.status}`);
      }
      const raw: unknown = await res.json();
      const items = unwrapItems(raw) as ObjectLike[];
      const merged = mergeCustomObjectsIntoNav(
        customNavigation(),
        items,
        Date.now(),
      );
      cachedAtRef.current = Date.now();
      cacheRef.current = merged;
      setApps(merged);
    } catch (err: unknown) {
      const e =
        err instanceof Error ? err : new Error(String(err));
      setError(e);
      // Return static-only nav on failure.
      const staticOnly = mergeCustomObjectsIntoNav(
        customNavigation(),
        [],
        Date.now(),
      );
      cacheRef.current = staticOnly;
      setApps(staticOnly);
    } finally {
      setIsLoading(false);
      fetchingRef.current = false;
    }
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    cachedAtRef.current = 0; // force miss
    await fetchNav();
  }, [fetchNav]);

  // ---- Mount: fetch if cache is stale ----
  useEffect(() => {
    const now = Date.now();
    if (cacheRef.current && cachedAtRef.current + TTL_MS > now) {
      // Cache hit — use it.
      setApps(cacheRef.current);
      setIsLoading(false);
      return;
    }
    fetchNav();
  }, [fetchNav]);

  // ---- visibilitychange: re-fetch when tab becomes visible ----
  useEffect(() => {
    const handler = (): void => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (cachedAtRef.current + TTL_MS <= now) {
          fetchNav();
        }
      }
    };
    document.addEventListener('visibilitychange', handler);
    return () => {
      document.removeEventListener('visibilitychange', handler);
    };
  }, [fetchNav]);

  return { apps, isLoading, error, refresh };
}
