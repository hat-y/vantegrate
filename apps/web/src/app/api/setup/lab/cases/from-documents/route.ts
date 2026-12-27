import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

/** The API copies up to 20 files in one request. */
const TIMEOUT_MS = 150_000;

/** BFF: POST /api/setup/lab/cases/from-documents. Rust enforces the grants. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/lab/cases/from-documents',
    method: 'POST',
    bodyText: await req.text(),
    timeoutMs: TIMEOUT_MS,
  });
}
