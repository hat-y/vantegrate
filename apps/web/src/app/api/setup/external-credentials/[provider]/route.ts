import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ provider: string }> };

/**
 * BFF: PUT / DELETE /api/setup/external-credentials/{provider} (S12). The PUT body carries the
 * secret: it is forwarded verbatim and never read, logged or echoed here. The session and
 * `setup:manage` are checked first; Rust enforces the grant and validates the secret.
 */
async function relay(method: 'PUT' | 'DELETE', req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { provider } = await ctx.params;
  const bodyText = method === 'PUT' ? await req.text() : undefined;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/external-credentials/${encodeURIComponent(provider)}`,
    method,
    bodyText,
  });
}

export const PUT = (req: NextRequest, ctx: Ctx) => relay('PUT', req, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx) => relay('DELETE', req, ctx);
