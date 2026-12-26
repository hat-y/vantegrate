import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

/** Longer than the 120 s the API waits for a model, so its own answer always arrives. */
const TIMEOUT_MS = 150_000;

/** BFF: POST /api/setup/lab/arconte/read. Rust enforces the grant `tool.agent-lab:execute`. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/lab/arconte/read',
    method: 'POST',
    bodyText: await req.text(),
    timeoutMs: TIMEOUT_MS,
  });
}
