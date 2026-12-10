import { NextRequest } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

type Ctx = { params: Promise<{ key: string }> };

/**
 * BFF: add / remove conjuntos de permisos from a group.
 * Proxies POST|DELETE /api/v1/permission-set-groups/:key/components
 */
export async function POST(request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}/components`,
    method: 'POST',
    bodyText,
  });
}

export async function DELETE(request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}/components`,
    method: 'DELETE',
    bodyText,
  });
}
