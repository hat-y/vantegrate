import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** BFF: GET and PUT /api/setup/channels/lines/{id}/sites. The sites of a web chat. */
async function relay(req: NextRequest, ctx: Ctx, method: 'GET' | 'PUT'): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/integrations/channels/lines/${encodeURIComponent(id)}/sites`,
    method,
    ...(method === 'PUT' ? { bodyText: await req.text() } : {}),
  });
}

export const GET = (req: NextRequest, ctx: Ctx) => relay(req, ctx, 'GET');
export const PUT = (req: NextRequest, ctx: Ctx) => relay(req, ctx, 'PUT');
