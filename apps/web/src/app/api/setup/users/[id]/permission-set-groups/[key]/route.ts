import { NextRequest } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

type Ctx = { params: Promise<{ id: string; key: string }> };

/**
 * BFF: grant / revoke a grupo de conjuntos de permisos on a user.
 * Proxies Rust /api/v1/users/:id/permission-set-groups/:key
 */
export async function POST(request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id, key } = await context.params;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/users/${encodeURIComponent(id)}/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'POST',
    bodyText,
  });
}

/** Expiration change: body `{"expirationDate": <RFC 3339 | null>}`. */
export async function PATCH(request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id, key } = await context.params;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/users/${encodeURIComponent(id)}/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'PATCH',
    bodyText,
  });
}

export async function DELETE(_request: NextRequest, context: Ctx) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id, key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/users/${encodeURIComponent(id)}/permission-set-groups/${encodeURIComponent(key)}`,
    method: 'DELETE',
  });
}
