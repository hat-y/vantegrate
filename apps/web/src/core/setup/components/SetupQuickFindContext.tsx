'use client';

import { useSyncExternalStore } from 'react';
import type { SetupSection } from '../types';

/**
 * The navigation of Setup, published by `SetupShell` for the header search, which lives above the
 * Setup layout. `null` outside Setup.
 */
let published: SetupSection[] | null = null;
const listeners = new Set<() => void>();

export function publishSetupNav(nav: SetupSection[] | null): void {
  published = nav;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePublishedSetupNav(): SetupSection[] | null {
  return useSyncExternalStore(
    subscribe,
    () => published,
    () => null,
  );
}
