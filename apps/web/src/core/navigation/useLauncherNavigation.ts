'use client';

/**
 * useLauncherNavigation.ts — client hook over the shared navigation store, which loads the
 * caller's apps and tabs from `GET /api/navigation` (BFF over Rust `GET /api/v1/navigation`).
 *
 * The backend is the only source of which apps/tabs the user sees (default-deny, already
 * filtered by grants and module licences). Fail-closed: while loading, on any HTTP/network
 * error or on a malformed body the hook returns NO apps (never a static list) and, on
 * failure, a Spanish error. Icons come from the backend `icon` field.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { NavApp } from '@/core/navigation/types';
import {
  NAVIGATION_ERROR_MESSAGE,
  ensureNavigationLoaded,
  getNavigationSnapshot,
  getServerNavigationSnapshot,
  refreshNavigation,
  subscribeNavigation,
} from '@/core/navigation/navigationStore';

export { NAVIGATION_ERROR_MESSAGE };

export interface LauncherNavigationState {
  apps: NavApp[];
  isLoading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
}

export function useLauncherNavigation(): LauncherNavigationState {
  const snap = useSyncExternalStore(
    subscribeNavigation,
    getNavigationSnapshot,
    getServerNavigationSnapshot,
  );

  useEffect(() => {
    void ensureNavigationLoaded();
    const onVisible = (): void => {
      // The store skips the request while its result is still fresh (30 s).
      if (document.visibilityState === 'visible') void ensureNavigationLoaded();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  return {
    apps: snap.apps,
    isLoading: snap.status === 'idle' || snap.status === 'loading',
    error: snap.error,
    refresh: refreshNavigation,
  };
}
