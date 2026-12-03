import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

/**
 * BFF: /api/setup/permission-sets
 * Proxies list + create to bravik-back /api/permission-sets.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/permission-sets',
    method: 'GET',
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = await req.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/permission-sets',
    method: 'POST',
    bodyText,
  });
}
