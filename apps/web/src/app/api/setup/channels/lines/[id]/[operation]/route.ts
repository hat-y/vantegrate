import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; operation: string }> };

const OPERATIONS = new Set(['connect', 'test', 'disconnect', 'manual']);
/** Longer than the 90 s the server gives an operation with Meta, so its answer is not lost here. */
const OPERATION_TIMEOUT_MS = 100_000;

/**
 * BFF: POST /api/setup/channels/lines/{id}/{connect|test|disconnect|manual}. Rust also asks for
 * `tool.external-credentials:execute`. The verification word of `manual` is relayed with
 * `Cache-Control: no-store` and never logged.
 */
export async function POST(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id, operation } = await ctx.params;
  if (!OPERATIONS.has(operation)) {
    return NextResponse.json({ error: 'No se encontró lo que buscabas.' }, { status: 404 });
  }
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/integrations/channels/lines/${encodeURIComponent(id)}/${operation}`,
    method: 'POST',
    timeoutMs: OPERATION_TIMEOUT_MS,
  });
}
