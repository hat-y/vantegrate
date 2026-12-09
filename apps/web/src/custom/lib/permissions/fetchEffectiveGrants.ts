import { cache } from 'react';
import { backendFetch } from '@/core/lib/backend/backendFetch';

/**
 * Effective grants for the current session: role ∪ permission sets ∪
 * groups ∪ hierarchy − muting. Same payload as GET /api/auth/me.
 *
 * Operate object CRUD (read / write / delete) is derived from these
 * keys — not from a JWT profile seed.
 */
export const fetchEffectiveGrants = cache(
  async (cookieHeader: string): Promise<readonly string[]> => {
    const res = await backendFetch(null, '/api/auth/me', {
      headers: {
        Cookie: cookieHeader,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      throw Object.assign(new Error(`upstream /me returned ${res.status}`), {
        status: res.status,
      });
    }

    const body = (await res.json()) as { user?: { permissions?: unknown } };
    const list = body.user?.permissions;
    if (!Array.isArray(list)) return [];
    return list.filter((key): key is string => typeof key === 'string');
  },
);
