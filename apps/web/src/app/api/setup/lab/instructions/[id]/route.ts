import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

const pathOf = async (ctx: Context) => `/api/v1/admin/lab/instructions/${encodeURIComponent((await ctx.params).id)}`;

/** BFF: GET /api/setup/lab/instructions/{id}. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(_req: NextRequest, ctx: Context): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: await pathOf(ctx), method: 'GET' });
}

/** BFF: PUT /api/setup/lab/instructions/{id}, with the same gate. */
export async function PUT(req: NextRequest, ctx: Context): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: await pathOf(ctx),
    method: 'PUT',
    bodyText: await req.text(),
  });
}
