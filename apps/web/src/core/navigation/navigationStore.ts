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

/** Loads the navigation unless a fresh result exists. Never rejects. */
export function ensureNavigationLoaded(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && snapshot.status === 'ready' && loadedAt + TTL_MS > Date.now()) {
    return Promise.resolve();
  }
  const mine = ++generation;
  // Keep the previous apps while refreshing a ready snapshot; otherwise show nothing.
  if (snapshot.status !== 'ready') {
    publish({ apps: [], status: 'loading', error: null });
  }
  const run = fetchApps().then(
    (apps) => {
      if (mine !== generation) return;
      loadedAt = Date.now();
      publish({ apps, status: 'ready', error: null });
    },
    () => {
      if (mine !== generation) return;
      loadedAt = 0;
      publish({ apps: [], status: 'error', error: new Error(NAVIGATION_ERROR_MESSAGE) });
    },
  );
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
