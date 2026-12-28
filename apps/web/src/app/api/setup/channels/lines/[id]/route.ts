import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** BFF: PATCH /api/setup/channels/lines/{id}. The id is encoded so it cannot escape the route. */
export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/integrations/channels/lines/${encodeURIComponent(id)}`,
    method: 'PATCH',
    bodyText: await req.text(),
  });
}
