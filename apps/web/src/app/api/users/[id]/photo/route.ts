import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { backendFetch } from '@/core/lib/backend/backendFetch';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEPT = ['content-type', 'etag', 'cache-control'] as const;

const none = (status: number) => new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * BFF: GET /api/users/{id}/photo?v=…, over `GET /api/v1/users/{id}/photo`. It adds the session so a
 * plain `<img>` works, and keeps the content type, the cache rules and nosniff of the API.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return none(404);
  const version = req.nextUrl.searchParams.get('v');
  const headers: Record<string, string> = { Cookie: auth.cookieHeader };
  const known = req.headers.get('if-none-match');
  if (known) headers['If-None-Match'] = known;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await backendFetch(
      req,
      `/api/v1/users/${id}/photo${version ? `?v=${encodeURIComponent(version)}` : ''}`,
      { headers, signal: controller.signal },
    );
    if (upstream.status !== 304 && !upstream.ok) {
      return none(upstream.status === 404 || upstream.status === 401 ? upstream.status : 502);
    }
    const out = new Headers({ 'X-Content-Type-Options': 'nosniff' });
    for (const name of KEPT) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    return new NextResponse(upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers: out });
  } catch {
    return none(502);
  } finally {
    clearTimeout(timer);
  }
}
