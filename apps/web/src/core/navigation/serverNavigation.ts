/**
 * customNavigation.ts — server-side resolver of the caller's navigation from
 * `GET /api/v1/navigation` (Rust, default-deny, per user).
 *
 * Server-only: reads the session cookie and calls the backend. The result is per user, so it
 * is never cached across requests. Fail-closed, never the static NavApp list: no session or a
 * 403 resolve to an empty navigation; a failed load throws, so it never reads as «sin apps».
 */

import { cookies } from 'next/headers';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { BackendError, SafeError } from '@/core/lib/errors/userError';
import type { NavApp } from '@/core/navigation/types';
import {
  navigationToNavApps,
  parseNavigationDto,
} from '@/core/navigation/fromBackend';

const LOAD_FAILED = 'No se pudo cargar la navegación.';

export async function resolveCustomNavigation(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _profile: 'admin' | 'user',
): Promise<NavApp[]> {
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) return [];
  let res: Response;
  let body: unknown;
  try {
    res = await backendFetch(null, '/api/v1/navigation', {
      headers: {
        Cookie: `vantegrate_session=${token}`,
        Accept: 'application/json',
      },
    });
    body = res.ok ? await res.json() : null;
  } catch (err) {
    console.error('[navigation] unreachable or unreadable', err);
    throw new SafeError(LOAD_FAILED);
  }
  if (res.status === 403) return [];
  if (!res.ok) throw new BackendError(res.status, null, LOAD_FAILED);
  const dto = parseNavigationDto(body);
  if (!dto) throw new SafeError(LOAD_FAILED);
  return navigationToNavApps(dto);
}
