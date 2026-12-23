import { SafeError } from '@/core/lib/errors/userError';
import type { NavApp } from './types';
import { navigationToNavApps, parseNavigationDto } from './fromBackend';

/**
 * Client-side store of the caller's navigation, fed by `GET /api/navigation` (BFF over Rust
 * `GET /api/v1/navigation`). One fetch is shared by the launcher, the tab bar and the tab
 * auto-tracking. Fail-closed: `apps` is empty while loading and after any failure; the
 * static NavApp list is never a fallback.
 */

export const NAVIGATION_ERROR_MESSAGE = 'No se pudo cargar la navegación.';
const TTL_MS = 30_000;
/**
 * Backoff before each retry of a failed REFRESH (two retries). The first load has no
 * retry: it stays fail-closed with the error until the next ensure.
 */
const REFRESH_RETRY_DELAYS_MS = [1_000, 3_000] as const;

export type NavigationStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface NavigationSnapshot {
  apps: NavApp[];
  status: NavigationStatus;
  error: Error | null;
}

const EMPTY: NavigationSnapshot = { apps: [], status: 'idle', error: null };

let snapshot: NavigationSnapshot = EMPTY;
let loadedAt = 0;
let inflight: Promise<void> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function publish(next: NavigationSnapshot): void {
  snapshot = next;
  for (const l of listeners) l();
}

export function subscribeNavigation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getNavigationSnapshot(): NavigationSnapshot {
  return snapshot;
}

export function getServerNavigationSnapshot(): NavigationSnapshot {
  return EMPTY;
}

async function fetchApps(): Promise<NavApp[]> {
  const res = await fetch('/api/navigation');
  if (!res.ok) throw new Error(`/api/navigation returned ${res.status}`);
  const dto = parseNavigationDto(await res.json());
  if (!dto) throw new Error('/api/navigation returned a malformed body');
  return navigationToNavApps(dto);
}

async function load(mine: number, retry: boolean): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      const apps = await fetchApps();
      if (mine !== generation) return;
      loadedAt = Date.now();
      publish({ apps, status: 'ready', error: null });
      return;
    } catch {
      if (mine !== generation) return;
      const delay = retry ? REFRESH_RETRY_DELAYS_MS[attempt] : undefined;
      if (delay === undefined) {
        loadedAt = 0;
        publish({ apps: [], status: 'error', error: new SafeError(NAVIGATION_ERROR_MESSAGE) });
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (mine !== generation) return;
    }
  }
}

/** Loads the navigation unless a fresh result exists. Never rejects. */
export function ensureNavigationLoaded(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && snapshot.status === 'ready' && loadedAt + TTL_MS > Date.now()) {
    return Promise.resolve();
  }
  const mine = ++generation;
  // A refresh of a ready snapshot keeps the previous apps and retries with backoff;
  // otherwise (first load, or after an error) show nothing and fail closed at once.
  const isRefresh = snapshot.status === 'ready';
  if (!isRefresh) {
    publish({ apps: [], status: 'loading', error: null });
  }
  const run = load(mine, isRefresh);
  const tracked: Promise<void> = run.finally(() => {
    if (inflight === tracked) inflight = null;
  });
  inflight = tracked;
  return tracked;
}

/** Forces a reload (e.g. after the admin changed the navigation). */
export function refreshNavigation(): Promise<void> {
  return ensureNavigationLoaded(true);
}

/**
 * After a change that the menu shows (apps, screens, grants): reads it again, also when a read from
 * before the change is still in flight. Nothing to do when nobody has loaded the menu.
 */
export function invalidateNavigation(): Promise<void> {
  if (snapshot.status === 'idle') return Promise.resolve();
  inflight = null;
  return ensureNavigationLoaded(true);
}

/** Test helper: back to the pristine state (also invalidates any in-flight load). */
export function resetNavigationStore(): void {
  generation++;
  inflight = null;
  loadedAt = 0;
  snapshot = EMPTY;
  for (const l of listeners) l();
}

/** Test helper: put a ready navigation in the store without a request. */
export function seedNavigationForTests(apps: NavApp[]): void {
  generation++;
  inflight = null;
  loadedAt = Date.now();
  publish({ apps, status: 'ready', error: null });
}
