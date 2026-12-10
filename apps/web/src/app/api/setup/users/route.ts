import { NextRequest } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

/**
 * BFF: /api/setup/users
 * Assignable users for conjunto de permisos Manage Assignments.
 */
export async function GET(_request: NextRequest) {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/users',
    method: 'GET',
  });
}
