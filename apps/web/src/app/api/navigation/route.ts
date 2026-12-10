import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

/**
 * GET /api/navigation: BFF over `GET /api/v1/navigation` (`NavigationDto`).
 *
 * Session first (401 without it, no upstream call), then a plain pass-through with the
 * tenant Host and the session cookie. The backend decides which apps/tabs the caller sees
 * (default-deny); the BFF never filters or fills in anything.
 */
export async function GET(req: Request) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path: '/api/v1/navigation',
    method: 'GET',
    cookieHeader: auth.cookieHeader,
    search: '',
  });
}
