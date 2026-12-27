import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/lab/cases/documents?q=. Rust enforces who may read the documents. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/lab/cases/documents',
    method: 'GET',
    search: req.nextUrl.search,
  });
}
