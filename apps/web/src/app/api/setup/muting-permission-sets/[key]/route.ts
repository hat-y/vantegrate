import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

type Ctx = { params: Promise<{ key: string }> };

/**
 * BFF: /api/setup/muting-permission-sets/[key]
 * GET / PUT / DELETE a muting permission set (group-scoped, Rust /api/v1).
 */
async function relay(request: NextRequest, context: Ctx, method: 'GET' | 'PUT' | 'DELETE') {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  const bodyText = method === 'PUT' ? await request.text() : undefined;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/muting-permission-sets/${encodeURIComponent(key)}`,
    method,
    bodyText,
  });
}

export const GET = (request: NextRequest, context: Ctx): Promise<NextResponse> =>
  relay(request, context, 'GET');
export const PUT = (request: NextRequest, context: Ctx): Promise<NextResponse> =>
  relay(request, context, 'PUT');
export const DELETE = (request: NextRequest, context: Ctx): Promise<NextResponse> =>
  relay(request, context, 'DELETE');
