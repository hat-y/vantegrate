import { NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/lab/agents. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/lab/agents',
    method: 'GET',
  });
}
