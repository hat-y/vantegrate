import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; caseId: string }> };

/** BFF: GET /api/setup/lab/tests/{id}/cases/{caseId}. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id, caseId } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/tests/${encodeURIComponent(id)}/cases/${encodeURIComponent(caseId)}`,
    method: 'GET',
  });
}
