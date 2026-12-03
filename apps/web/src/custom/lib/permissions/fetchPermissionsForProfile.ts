import { cache } from 'react';

import type { CapabilityMap } from './types';
import { seedPermissions } from './seedPermissions';
import { resolvePermissionsFromUpstream } from '@/app/api/permissions/_shared';

/**
 * Tag used in `console.warn` so production-side filters can grep
 * the seed-fallback event without false positives.
 */
const FALLBACK_TAG = '[vantegrate/permissions] seed fallback invoked';

/**
 * Detect whether an error from `resolvePermissionsFromUpstream` is a
 * 404 (no override for the profile) versus a real failure that should
 * trigger the seed fallback.
 */
function isNotFound(err: unknown): boolean {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    return status === 404;
  }
  return false;
}

/**
 * bravik-back returns 404 + `ROUTE_NOT_FOUND` when the permissions
 * route itself is not deployed yet. That is infrastructure-missing,
 * not "this profile has no override" — use the transitional seed so
 * built-ins stay usable until `add-real-permissions-endpoint` lands.
 */
function isRouteNotFound(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'ROUTE_NOT_FOUND';
}

/**
 * Server-only client for GET /api/permissions/[profile] (unused by Operate).
 * Operate table CRUD uses `fetchEffectiveGrants` → `/api/auth/me`.
 *
 * Behavior:
 * - 200 upstream: returns the parsed CapabilityMap.
 * - 404 + ROUTE_NOT_FOUND: seed fallback (endpoint not deployed yet).
 * - 404 (semantic, no override for profile): returns `{}`.
 * - 5xx / timeout / network failure: falls back to `seedPermissions(profile)`
 *   and logs `console.warn` with the FALLBACK_TAG.
 *
 * Wrapped in `React.cache` so multiple calls in the same request do
 * not re-fetch. The cache is request-scoped by construction.
 */
export const fetchPermissionsForProfile = cache(
  async (profile: 'admin' | 'agent' | 'user'): Promise<CapabilityMap> => {
    try {
      const map = await resolvePermissionsFromUpstream(profile);
      return map as CapabilityMap;
    } catch (err) {
      if (isNotFound(err) && !isRouteNotFound(err)) {
        return {};
      }
      // ROUTE_NOT_FOUND / 5xx / network / timeout -> seed fallback
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(`${FALLBACK_TAG} for profile=${profile} (upstream error: ${reason})`);
      return seedPermissions(profile);
    }
  },
);
