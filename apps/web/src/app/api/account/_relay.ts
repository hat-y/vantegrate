import type { NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend, type ProxyOptions } from '@/core/lib/backend/proxy';

/**
 * The routes of one's own account (`/api/v1/me/...`): session first (401 without it, no upstream
 * call), then a pass-through. The API refuses them inside «Ver como».
 */
export async function relayMine(
  req: Request,
  path: string,
  options: Pick<ProxyOptions, 'bodyText' | 'withRefresh' | 'refuses401'> = {},
): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path,
    method: req.method,
    bodyText: '',
    cookieHeader: auth.cookieHeader,
    search: '',
    ...options,
  });
}
