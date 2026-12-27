import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

const pathOf = async (ctx: Ctx) => `/api/v1/admin/lab/cases/${encodeURIComponent((await ctx.params).id)}`;

/** BFF: GET /api/setup/lab/cases/{id}. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: await pathOf(ctx), method: 'GET' });
}

/** BFF: PATCH /api/setup/lab/cases/{id}, with the same gate. */
export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: await pathOf(ctx),
    method: 'PATCH',
    bodyText: await req.text(),
  });
}
