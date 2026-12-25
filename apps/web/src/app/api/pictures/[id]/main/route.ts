import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export const dynamic = 'force-dynamic';

/** BFF: chooses the main picture of its product. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBackend({
    source: req,
    path: `/api/core/media/${encodeURIComponent(id)}/main`,
    method: 'POST',
    cookieHeader: auth.cookieHeader,
    search: '',
    bodyText: '',
  });
}
