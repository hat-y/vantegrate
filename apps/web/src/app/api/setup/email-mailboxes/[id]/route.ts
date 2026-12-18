import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * BFF: GET / PUT / DELETE /api/setup/email-mailboxes/{id}. The session and `setup:manage` are
 * checked first; Rust enforces the grant `tool.email-mailbox:execute` and validates the body. The
 * id is encoded so it cannot escape the route.
 */
async function relay(
  method: 'GET' | 'PUT' | 'DELETE',
  req: NextRequest | null,
  ctx: Ctx,
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/email-mailboxes/${encodeURIComponent(id)}`,
    method,
    bodyText: method === 'PUT' && req ? await req.text() : undefined,
  });
}

export const GET = (_req: NextRequest, ctx: Ctx) => relay('GET', null, ctx);
export const PUT = (req: NextRequest, ctx: Ctx) => relay('PUT', req, ctx);
export const DELETE = (_req: NextRequest, ctx: Ctx) => relay('DELETE', null, ctx);
