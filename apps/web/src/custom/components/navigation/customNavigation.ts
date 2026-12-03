/**
 * customNavigation.ts — server-side resolver that merges the custom
 * static NavApp list with the dynamic tail from GET /api/objects.
 *
 * Server-only: imports listObjects() → backServerFetch → next/headers.
 * Must never be imported into a 'use client' module.
 *
 * REQ-DYN-007: unstable_cache with revalidate: 30, tags: ['custom-objects:list'].
 */

import { unstable_cache } from 'next/cache';
import type { NavApp } from '@/core/navigation/types';
import { customNavigation } from '@/custom/navigation/customNavigation';
import { listObjects } from '@/custom/lib/customObjectsClient';
import { mergeCustomObjectsIntoNav } from '@/core/components/navigation/mergeNav';

// ---------------------------------------------------------------------------
// Cached listObjects wrapper — REQ-DYN-007
// ---------------------------------------------------------------------------

const cachedListObjects = unstable_cache(
  async () => listObjects(),
  ['custom-objects:list'],
  { revalidate: 30, tags: ['custom-objects:list'] },
);

// ---------------------------------------------------------------------------
// resolveCustomNavigation
// ---------------------------------------------------------------------------

/**
 * Resolve the full navigation (static built-ins + dynamic tail) for a profile.
 *
 * Failure mode: catches errors from listObjects() and returns static-only nav
 * so the launcher stays usable when the BFF is degraded (design §9).
 */
export async function resolveCustomNavigation(
  _profile: 'admin' | 'user',
): Promise<NavApp[]> {
  try {
    const objects = await cachedListObjects();
    return mergeCustomObjectsIntoNav(
      customNavigation(),
      objects,
      Date.now(),
    );
  } catch {
    // Resilient: return static-only nav on any fetch/validation error.
    return mergeCustomObjectsIntoNav(
      customNavigation(),
      [],
      Date.now(),
    );
  }
}
