import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: POST /api/setup/lab/cases/reviews/{id}/confirm. Rust enforces the grant `tool.agent-lab:execute`. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/cases/reviews/${encodeURIComponent((await ctx.params).id)}/confirm`,
    method: 'POST',
    bodyText: await req.text(),
  });
}
