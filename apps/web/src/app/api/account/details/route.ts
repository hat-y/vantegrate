import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/account/details: BFF over `PATCH /api/v1/me/details` (S13).
 * A person writes their name, job title and phone. Session first (401 without it, no upstream call), then a plain
 * pass-through: the backend trims, validates and audits.
 */
export async function PATCH(req: Request) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path: '/api/v1/me/details',
    method: 'PATCH',
    bodyText: await req.text(),
    cookieHeader: auth.cookieHeader,
    search: '',
  });
}
