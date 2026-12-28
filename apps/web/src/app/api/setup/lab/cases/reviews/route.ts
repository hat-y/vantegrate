import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

const PATH = '/api/v1/admin/lab/cases/reviews';

/** BFF: GET /api/setup/lab/cases/reviews. Rust enforces the grant `tool.agent-lab:execute`. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: PATH, method: 'GET', search: req.nextUrl.search });
}

/** BFF: POST /api/setup/lab/cases/reviews, one file. Rust also asks `tool.agent-lab-run:execute`. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({ cookieHeader: auth.cookieHeader, path: PATH, method: 'POST', bodyText: await req.text() });
}
