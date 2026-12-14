import { NextRequest, type NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

/**
 * BFF: /api/setup/users
 * GET: assignable users (Manage Assignments and Setup → Usuarios).
 * POST: invites a new user (`POST /api/v1/admin/users`): the backend emails the invitation link.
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

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const bodyText = await request.text();
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/users',
    method: 'POST',
    bodyText,
  });
}
