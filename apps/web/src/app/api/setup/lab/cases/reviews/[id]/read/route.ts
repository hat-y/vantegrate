import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: POST /api/setup/lab/cases/reviews/{id}/read. Rust enforces the grant `tool.agent-lab-run:execute`. */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/cases/reviews/${encodeURIComponent((await ctx.params).id)}/read`,
    method: 'POST',
  });
}
