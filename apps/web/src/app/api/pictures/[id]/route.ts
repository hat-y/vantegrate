import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** BFF: one picture, over `/api/core/media/{id}`: the file itself, or its removal. */
async function handle(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const res = await proxyToBackend({
    source: req,
    path: `/api/core/media/${encodeURIComponent(id)}`,
    method: req.method,
    cookieHeader: auth.cookieHeader,
    search: '',
    binary: req.method === 'GET',
  });
  // The API serves it to a signed-in person only: the browser may keep it, a shared cache may not.
  if (req.method === 'GET' && res.ok) res.headers.set('Cache-Control', 'private, max-age=300');
  return res;
}

export { handle as GET, handle as DELETE };
