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

/**
 * The only non-GET/POST routes of `/api/v1/ai` (S17): rename one conversation, delete one and delete
 * the whole history. Anything else answers 405 here instead of reaching the backend.
 */
function manageable(method: 'PATCH' | 'DELETE', path: string[]): boolean {
  if (method === 'DELETE' && isFeedback(path)) return true;
  if (path[0] !== 'threads') return false;
  if (method === 'PATCH') return path.length === 2;
  return path.length === 1 || path.length === 2;
}

/** `messages/:id/feedback`: the author's 👍/👎 on one answer (S28), written with PUT and withdrawn with DELETE. */
function isFeedback(path: string[]): boolean {
  return path.length === 3 && path[0] === 'messages' && path[2] === 'feedback';
}

function notAllowed(allow: string) {
  return new NextResponse(null, { status: 405, headers: { Allow: allow, 'Cache-Control': 'no-store' } });
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!manageable('PATCH', path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'PATCH');
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!manageable('DELETE', path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'DELETE');
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!isFeedback(path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'PUT');
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'POST');
}
