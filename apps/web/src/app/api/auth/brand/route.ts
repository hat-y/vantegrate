import { NextRequest, NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 5_000;

/**
 * Public BFF: /api/auth/brand
 * Returns the tenant's public display name and logo metadata for the login screen.
 * The tenant is resolved from the forwarded Host header; no session is required.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await backendFetch(req, '/api/v1/auth/brand', {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (upstream.status === 404) {
      return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });
    }
    if (!upstream.ok) {
      return NextResponse.json(
        { error: 'Brand metadata unavailable' },
        { status: upstream.status >= 500 ? 502 : upstream.status },
      );
    }
    const payload = await upstream.json();
    const res = NextResponse.json(payload, { status: 200 });
    const cacheControl = upstream.headers.get('cache-control');
    if (cacheControl) res.headers.set('Cache-Control', cacheControl);
    return res;
  } catch {
    return NextResponse.json({ error: 'Brand metadata unavailable' }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
