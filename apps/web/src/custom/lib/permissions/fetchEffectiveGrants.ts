import { cache } from 'react';

/**
 * Effective grants for the current session: role ∪ permission sets ∪
 * groups ∪ hierarchy − muting. Same payload as GET /api/auth/me.
 *
 * Operate object CRUD (read / write / delete) is derived from these
 * keys — not from a JWT profile seed.
 */
export const fetchEffectiveGrants = cache(
  async (cookieHeader: string): Promise<readonly string[]> => {
    const base = (
      process.env.BACK_URL ??
      process.env.BRAVIK_BACK_URL ??
      'http://localhost:3001'
    ).replace(/\/$/, '');

    const res = await fetch(`${base}/api/auth/me`, {
      headers: {
        Cookie: cookieHeader,
        Accept: 'application/json',
      },
      cache: 'no-store',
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
