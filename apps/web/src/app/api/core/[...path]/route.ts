import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '../_shared';
import {
  appNameForCorePath,
  requireAppAccess,
} from '@/core/auth/requireAppAccess';
import { userMessage } from '@/core/lib/errors/userError';
import { CustomObjectError } from '@/core/types/customObjects';
import { isProxyMethod, proxyToBackend } from '@/core/lib/backend/proxy';

const TIMEOUT_MS = 60_000;

const APP_UNAVAILABLE = 'No se pudo verificar tu acceso. Intentá de nuevo.';

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;

  const gatedApp = appNameForCorePath(pathSegments);
  if (gatedApp) {
    try {
      await requireAppAccess(gatedApp);
    } catch (err) {
      if (err instanceof CustomObjectError) {
        return NextResponse.json(
          {
            statusCode: err.statusCode,
            error: { 401: 'Unauthorized', 503: 'Service Unavailable' }[err.statusCode] ?? 'Forbidden',
            message: userMessage(err, APP_UNAVAILABLE),
            code: err.code,
          },
          { status: err.statusCode },
        );
      }
      throw err;
    }
  }

  if (!isProxyMethod(req.method)) {
    console.warn('[core-proxy] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  return proxyToBackend({
    source: req,
    path: `/api/${tail}`,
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
