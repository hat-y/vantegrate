import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

type Ctx = { params: Promise<{ key: string }> };

/**
 * BFF: /api/setup/permission-set-groups/[key]
 * GET / PUT / DELETE a grupo de conjuntos de permisos.
 */
export async function GET(_request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'GET',
  });
}

export async function PUT(request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'PUT',
    bodyText,
  });
}

export async function DELETE(_request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'DELETE',
  });
}
