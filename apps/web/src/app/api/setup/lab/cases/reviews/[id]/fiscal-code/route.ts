import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/lab/cases/reviews/{id}/fiscal-code. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/cases/reviews/${encodeURIComponent((await ctx.params).id)}/fiscal-code`,
    method: 'GET',
  });
}
