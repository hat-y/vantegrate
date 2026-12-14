import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { backendFetch } from '@/core/lib/backend/backendFetch';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

async function relay(req: NextRequest, path: string[], method: string) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const tail = path.map((s) => encodeURIComponent(s)).join('/');
  const headers: Record<string, string> = { Cookie: auth.cookieHeader };
  const last = req.headers.get('last-event-id');
  if (last) headers['Last-Event-ID'] = last;
  const body = method === 'GET' ? undefined : await req.text();
  if (body) headers['Content-Type'] = 'application/json';
  const raw = await backendFetch(req, `/api/v1/ai/${tail}${new URL(req.url).search}`, {
    method,
    headers,
    body,
  });
  const text = await raw.text();
  const type = raw.headers.get('content-type') ?? 'application/json';
  const out = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': type });
  const run = raw.headers.get('x-run-id');
  if (run) out.set('x-run-id', run);
  return new NextResponse(text, { status: raw.status, headers: out });
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'GET');
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'POST');
}
