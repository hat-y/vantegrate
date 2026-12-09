import { cache } from 'react';
import { backendFetch } from '@/core/lib/backend/backendFetch';

/**
 * Effective grants for the current session: role ∪ permission sets ∪
 * groups ∪ hierarchy − muting. Same payload as GET /api/v1/auth/me.
 *
 * Throws on ANY failure (non-2xx or malformed body): callers fail closed,
 * an unreadable /me is never an empty (let alone permissive) grant list.
 *
 * Operate object CRUD (read / write / delete) is derived from these
 * keys — not from a JWT profile seed.
 */
export const fetchEffectiveGrants = cache(
  async (cookieHeader: string): Promise<readonly string[]> => {
    const res = await backendFetch(null, '/api/v1/auth/me', {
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
    if (!Array.isArray(list)) {
      throw Object.assign(new Error('upstream /me has no permissions list'), {
        status: 502,
      });
    }
    return list.filter((key): key is string => typeof key === 'string');
  },
);
