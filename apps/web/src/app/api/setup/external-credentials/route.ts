import { NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * BFF: GET /api/setup/external-credentials (S12). Relays the list (provider, label, last4,
 * validatedAt, updatedAt, configured) of `/api/v1/admin/external-credentials`; Rust enforces the
 * grant `tool.external-credentials:execute`. Nothing is logged here.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/external-credentials',
    method: 'GET',
  });
}
