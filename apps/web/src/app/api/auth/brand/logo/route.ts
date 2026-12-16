import { NextRequest, NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 5_000;

/**
 * Public BFF: /api/auth/brand/logo
 * Streams the tenant's uploaded brand logo for the login screen with ETag and caching.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    const ifNoneMatch = req.headers.get('if-none-match');
    if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;

    const upstream = await backendFetch(req, '/api/v1/auth/brand/logo', {
      headers,
      signal: controller.signal,
    });

    if (upstream.status === 304) {
      const res = new NextResponse(null, { status: 304 });
      const etag = upstream.headers.get('etag');
      const cacheControl = upstream.headers.get('cache-control');
      if (etag) res.headers.set('ETag', etag);
      if (cacheControl) res.headers.set('Cache-Control', cacheControl);
      return res;
    }

    if (!upstream.ok) {
      return new NextResponse(null, { status: upstream.status === 404 ? 404 : 502 });
    }

    const bytes = await upstream.arrayBuffer();
    const res = new NextResponse(bytes, { status: 200 });
    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
    const etag = upstream.headers.get('etag');
    const cacheControl = upstream.headers.get('cache-control');
    res.headers.set('Content-Type', contentType);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    if (etag) res.headers.set('ETag', etag);
    if (cacheControl) res.headers.set('Cache-Control', cacheControl);
    return res;
  } catch {
    return new NextResponse(null, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
