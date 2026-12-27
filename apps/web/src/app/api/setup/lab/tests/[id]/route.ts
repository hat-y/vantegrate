import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/lab/tests/{id}. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/tests/${encodeURIComponent((await ctx.params).id)}`,
    method: 'GET',
  });
}
