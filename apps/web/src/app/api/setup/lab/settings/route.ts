import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

const PATH = '/api/v1/admin/lab/settings';

/** BFF: GET /api/setup/lab/settings. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: PATH, method: 'GET' });
}

/** BFF: PUT /api/setup/lab/settings, with the same gate. */
export async function PUT(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: PATH, method: 'PUT', bodyText: await req.text() });
}
