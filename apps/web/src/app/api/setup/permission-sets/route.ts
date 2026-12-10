import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

/**
 * BFF: /api/setup/permission-sets
 * Proxies list + create to Rust /api/v1/permission-sets.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/permission-sets',
    method: 'GET',
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = await req.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/permission-sets',
    method: 'POST',
    bodyText,
  });
}
