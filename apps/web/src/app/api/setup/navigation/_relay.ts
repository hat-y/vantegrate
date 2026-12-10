import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

export const ADMIN_NAVIGATION_PATH = '/api/v1/admin/navigation';

export const seg = (value: string): string => encodeURIComponent(value);

/**
 * One Setup navigation call: setup:manage gate first (fail-closed, no upstream
 * call without it), then the exact Rust `/api/v1/admin/navigation` route with
 * the body untouched (typeshare types, problem+json relayed as is).
 */
export async function relayNavigation(
  request: NextRequest | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  suffix: string,
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = request && method !== 'GET' ? await request.text() : undefined;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `${ADMIN_NAVIGATION_PATH}${suffix}`,
    method,
    bodyText,
  });
}
