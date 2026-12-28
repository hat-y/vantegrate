import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: POST /api/setup/channels/lines. Creates a channel; Rust validates the body. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/integrations/channels/lines',
    method: 'POST',
    bodyText: await req.text(),
  });
}
