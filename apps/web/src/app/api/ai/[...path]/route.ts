import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { streamBackend } from '../streamBackend';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

/**
 * BFF over `/api/v1/ai/*`. The upstream body is piped through without buffering so an SSE run
 * reaches the browser token by token; when the browser goes away (`req.signal`) the upstream
 * request is aborted, which is what cancels the model call in the backend.
 */
async function relay(req: NextRequest, path: string[], method: string) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const tail = path.map((s) => encodeURIComponent(s)).join('/');
  const headers: Record<string, string> = { Cookie: auth.cookieHeader };
  const last = req.headers.get('last-event-id');
  if (last) headers['Last-Event-ID'] = last;
  const body = method === 'GET' ? undefined : await req.text();
  if (body) headers['Content-Type'] = 'application/json';
  let raw: Response;
  try {
    raw = await streamBackend(req, `/api/v1/ai/${tail}${new URL(req.url).search}`, {
      method,
      headers,
      body,
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal.aborted) return new NextResponse(null, { status: 499 });
    throw err;
  }
  const type = raw.headers.get('content-type') ?? 'application/json';
  const out = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': type });
  const run = raw.headers.get('x-run-id');
  if (run) out.set('x-run-id', run);
  if (type.startsWith('text/event-stream')) out.set('X-Accel-Buffering', 'no');
  return new NextResponse(raw.body, { status: raw.status, headers: out });
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'GET');
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'POST');
}
