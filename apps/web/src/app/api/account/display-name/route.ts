import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

/**
 * PUT /api/account/display-name: BFF over `PUT /api/v1/me/display-name` (user-profile S2).
 * A person renames themselves. Session first (401 without it, no upstream call), then a plain
 * pass-through: the backend trims and validates the name and audits the change.
 */
export async function PUT(req: Request) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path: '/api/v1/me/display-name',
    method: 'PUT',
    bodyText: await req.text(),
    cookieHeader: auth.cookieHeader,
    search: '',
  });
}
