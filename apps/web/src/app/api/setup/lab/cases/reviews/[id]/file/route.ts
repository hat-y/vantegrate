import { NextRequest, NextResponse } from 'next/server';
import { userMessage } from '@/core/lib/errors/userError';
import { authorizeSetupAdmin, proxyToBack } from '../../../../../_shared';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/lab/cases/reviews/{id}/file, the uploaded file. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const res: NextResponse = await proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/lab/cases/reviews/${encodeURIComponent((await ctx.params).id)}/file`,
    method: 'GET',
    binary: true,
  });
  if (res.ok) return res;
  // The viewer paints the answer as is: a person reads a sentence, not JSON.
  const body: unknown = await res.json().catch(() => null);
  return new Response(userMessage(body, 'No se pudo abrir el archivo. Intentá de nuevo.'), {
    status: res.status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
