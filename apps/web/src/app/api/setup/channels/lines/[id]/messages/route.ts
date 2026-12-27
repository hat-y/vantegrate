import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * BFF: GET /api/setup/channels/lines/{id}/messages. The latest customer messages of one channel;
 * Rust also asks for the console's read permission.
 */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/integrations/channels/lines/${encodeURIComponent(id)}/messages`,
    method: 'GET',
  });
}
