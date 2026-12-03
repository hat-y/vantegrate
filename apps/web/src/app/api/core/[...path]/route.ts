import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '../_shared';
import {
  appNameForCorePath,
  requireAppAccess,
} from '@/core/auth/requireAppAccess';
import { CustomObjectError } from '@/custom/types/customObjects';

const TIMEOUT_MS = 60_000;

function upstreamBaseUrl(): string {
  // Prefer BACK_URL; fall back to the legacy BRAVIK_BACK_URL alias so old
  // .env files keep working during the cutover.
  const url = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  return url.replace(/\/$/, '');
}

function buildUpstreamUrl(req: NextRequest, pathSegments: string[]): string {
  const base = upstreamBaseUrl();
  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  const url = new URL(`${base}/api/${tail}`);
  const reqUrl = new URL(req.url);
  reqUrl.searchParams.forEach((value, key) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

function isPathAllowed(method: string): boolean {
  return method === 'GET' || method === 'POST' || method === 'PATCH';
}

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
            error: err.statusCode === 401 ? 'Unauthorized' : 'Forbidden',
            message: err.message,
            code: err.code,
          },
          { status: err.statusCode },
        );
      }
      throw err;
    }
  }

  if (!isPathAllowed(req.method)) {
    console.warn('[core-proxy] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const upstreamUrl = buildUpstreamUrl(req, pathSegments);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let bodyText = '';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    bodyText = await req.text();
  }

  try {
    const headers: Record<string, string> = {
      Cookie: auth.cookieHeader,
    };
    if (bodyText) headers['Content-Type'] = 'application/json';

    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: bodyText || undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    const responseHeaders = new Headers();
    responseHeaders.set('Cache-Control', 'no-store');
    const upstreamContentType = upstreamRes.headers.get('Content-Type');
    if (
      upstreamContentType &&
      (upstreamContentType.startsWith('application/json') ||
        upstreamContentType.startsWith('application/problem+json'))
    ) {
      responseHeaders.set('Content-Type', upstreamContentType);
    } else {
      responseHeaders.set('Content-Type', 'application/json');
    }

    const responseBody = await upstreamRes.text();
    return new NextResponse(responseBody, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  } catch (err: unknown) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return NextResponse.json(
      {
        error: isAbort
          ? 'Backend: el servicio no respondió a tiempo.'
          : 'Backend: no se pudo contactar el servicio.',
      },
      { status: isAbort ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function PUT() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function DELETE() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
