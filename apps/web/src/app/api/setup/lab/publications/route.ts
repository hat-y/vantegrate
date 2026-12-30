import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: POST /api/setup/lab/publications. Rust enforces the grant `tool.agent-lab-publish:execute`. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/lab/publications',
    method: 'POST',
    bodyText: await req.text(),
  });
}
