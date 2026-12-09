'use client';

import { useSyncExternalStore } from 'react';

/**
 * Viewport class shared by the compact chat console:
 * phone < 768, tablet 768-1279, laptop 1280-1439, desktop >= 1440.
 */
export type Breakpoint = 'phone' | 'tablet' | 'laptop' | 'desktop';

const QUERIES = [
  '(max-width: 767.98px)',
  '(max-width: 1279.98px)',
  '(max-width: 1439.98px)',
] as const;

function hasMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

function subscribe(onChange: () => void): () => void {
  if (!hasMatchMedia()) return () => {};
  const lists = QUERIES.map((q) => window.matchMedia(q));
  lists.forEach((l) => l.addEventListener('change', onChange));
  return () => lists.forEach((l) => l.removeEventListener('change', onChange));
}

function snapshot(): Breakpoint {
  if (!hasMatchMedia()) return 'desktop';
  const [phone, tablet, laptop] = QUERIES.map((q) => window.matchMedia(q).matches);
  if (phone) return 'phone';
  if (tablet) return 'tablet';
  if (laptop) return 'laptop';
  return 'desktop';
}

/** Server and hydration render as `desktop`; the client then follows `matchMedia`. */
export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, snapshot, () => 'desktop');
}
