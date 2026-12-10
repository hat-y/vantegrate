import { NextRequest } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: /api/setup/permission-set-groups/[key]/assignments
 * Lists users currently granted this grupo de conjuntos de permisos.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ key: string }> },
) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { key } = await context.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/permission-set-groups/${encodeURIComponent(key)}/assignments`,
    method: 'GET',
  });
}
