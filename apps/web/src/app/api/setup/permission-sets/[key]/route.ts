import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

/**
 * BFF: /api/setup/permission-sets/[key]
 * Proxies get / update / delete to the Rust backend.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ key: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-sets/${encodeURIComponent(key)}`,
    method: 'GET',
  });
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ key: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  const bodyText = await req.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-sets/${encodeURIComponent(key)}`,
    method: 'PUT',
    bodyText,
  });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ key: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-sets/${encodeURIComponent(key)}`,
    method: 'DELETE',
  });
}
