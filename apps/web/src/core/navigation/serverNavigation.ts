/**
 * customNavigation.ts — server-side resolver of the caller's navigation from
 * `GET /api/v1/navigation` (Rust, default-deny, per user).
 *
 * Server-only: reads the session cookie and calls the backend. The result is per user, so it
 * is never cached across requests. Fail-closed: no session, a backend error or a malformed
 * body resolve to an empty navigation (callers then show the placeholder), never to the
 * static NavApp list.
 */

import { cookies } from 'next/headers';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import type { NavApp } from '@/core/navigation/types';
import {
  navigationToNavApps,
  parseNavigationDto,
} from '@/core/navigation/fromBackend';

export async function resolveCustomNavigation(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _profile: 'admin' | 'user',
): Promise<NavApp[]> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get('vantegrate_session')?.value;
    if (!token) return [];
    const res = await backendFetch(null, '/api/v1/navigation', {
      headers: {
        Cookie: `vantegrate_session=${token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return [];
    const dto = parseNavigationDto(await res.json());
    return dto ? navigationToNavApps(dto) : [];
  } catch {
    return [];
  }
}
