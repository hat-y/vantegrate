import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

const UPSTREAM = '/api/v1/admin/settings/company';

/**
 * BFF: /api/setup/settings/company
 * Proxies company profile reads and updates to the Rust backend (`setup:manage`).
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: UPSTREAM,
    method: 'GET',
  });
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = await req.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: UPSTREAM,
    method: 'PUT',
    bodyText,
  });
}
