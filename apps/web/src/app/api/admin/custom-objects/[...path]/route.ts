import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeObjectsRequest,
  buildUpstreamUrl,
} from '../../../objects/_shared';
import { isProxyMethod, proxyToBackend } from '@/core/lib/backend/proxy';

// ---------------------------------------------------------------------------
// /api/admin/custom-objects/[...path]  —  BFF proxy for admin lifecycle.
//
// Same forwarding semantics as /api/objects/[...path] but mounted under
// /api/admin/custom-objects.  No consumers in MVP — left as a forward-
// compatible seam for the follow-up "Objetos" admin tab.
//
// Allowlist: GET, POST, PATCH, PUT, DELETE.  HEAD/OPTIONS → 405.
// ---------------------------------------------------------------------------

const TIMEOUT_MS = 60_000;

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeObjectsRequest();
  if (!auth.ok) return auth.response;

  if (!isProxyMethod(req.method)) {
    console.warn('[admin-bff] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const upstream = new URL(buildUpstreamUrl(req, pathSegments, '/api/v1/admin/custom-objects'));
  return proxyToBackend({
    source: req,
    path: upstream.pathname,
    search: upstream.search,
    method: req.method,
    cookieHeader: auth.cookieHeader,
    timeoutMs: TIMEOUT_MS,
  });
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function PUT(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
