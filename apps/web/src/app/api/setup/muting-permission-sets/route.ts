import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

/**
 * BFF: /api/setup/muting-permission-sets
 * Proxies list (optional `?permissionSetGroupKey=`) + create to Rust
 * /api/v1/muting-permission-sets, bodies untouched (typeshare types).
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { search } = new URL(request.url);
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/muting-permission-sets${search}`,
    method: 'GET',
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/muting-permission-sets',
    method: 'POST',
    bodyText,
  });
}
