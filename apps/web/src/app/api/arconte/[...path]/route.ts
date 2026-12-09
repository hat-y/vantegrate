import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '../../core/_shared';
import { requireAppAccess } from '@/core/auth/requireAppAccess';
import { CustomObjectError } from '@/custom/types/customObjects';
import { isProxyMethod, proxyToBackend } from '@/core/lib/backend/proxy';

// Above the backend's longest n8n call (`N8N_ARCONTE_TIMEOUT_MS`, default 120 s): the fan-out
// answers once every model has finished or timed out.
const TIMEOUT_MS = 150_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB


async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;

  try {
    await requireAppAccess('arconte');
  } catch (err) {
    if (err instanceof CustomObjectError) {
      return NextResponse.json(
        {
          statusCode: err.statusCode,
          error: err.statusCode === 401 ? 'Unauthorized' : 'Forbidden',
          message: err.message,
          code: err.code,
        },
        { status: err.statusCode },
      );
    }
    throw err;
  }

  if (!isProxyMethod(req.method)) {
    console.warn('[arconte-proxy] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const contentLength = req.headers.get('Content-Length');
  if (contentLength && Number.parseInt(contentLength, 10) > MAX_BODY_BYTES) {
    return NextResponse.json(
      { code: 'ARCONTE_BODY_TOO_LARGE', error: 'El archivo es demasiado grande. Máximo 16 MB.' },
      { status: 413 },
    );
  }

  const bodyText = await req.text();

  if (bodyText.length > MAX_BODY_BYTES) {
    return NextResponse.json(
      { code: 'ARCONTE_BODY_TOO_LARGE', error: 'El archivo es demasiado grande. Máximo 16 MB.' },
      { status: 413 },
    );
  }

  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  return proxyToBackend({
    source: req,
    path: `/api/v1/arconte/${tail}`,
    method: req.method,
    bodyText,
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
export async function HEAD() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function OPTIONS() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
