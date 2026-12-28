import { NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * BFF: GET /api/setup/channels. The channels of the organization with their figures, from
 * `/api/v1/admin/integrations/channels`; Rust enforces `tool.sellium-channels:execute`.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/integrations/channels',
    method: 'GET',
  });
}
