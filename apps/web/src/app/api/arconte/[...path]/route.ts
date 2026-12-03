import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '../../core/_shared';
import { requireAppAccess } from '@/core/auth/requireAppAccess';
import { CustomObjectError } from '@/custom/types/customObjects';

const TIMEOUT_MS = 60_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB

function upstreamBaseUrl(): string {
  const url = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  return url.replace(/\/$/, '');
}

function buildUpstreamUrl(req: NextRequest, pathSegments: string[]): string {
  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  const url = new URL(`${upstreamBaseUrl()}/api/arconte/${tail}`);
  req.nextUrl.searchParams.forEach((v, k) => url.searchParams.set(k, v));
  return url.toString();
}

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

  if (req.method !== 'GET' && req.method !== 'POST') {
    console.warn('[arconte-proxy] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const upstreamUrl = buildUpstreamUrl(req, pathSegments);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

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

  try {
    const headers: Record<string, string> = { Cookie: auth.cookieHeader };
    if (bodyText) headers['Content-Type'] = 'application/json';

    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: bodyText || undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    const resHeaders = new Headers({ 'Cache-Control': 'no-store' });
    const ct = upstreamRes.headers.get('Content-Type');
    resHeaders.set(
      'Content-Type',
      ct && (ct.startsWith('application/json') || ct.startsWith('application/problem+json'))
        ? ct
        : 'application/json',
    );
    return new NextResponse(await upstreamRes.text(), { status: upstreamRes.status, headers: resHeaders });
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

export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
export async function PUT() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function PATCH() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function DELETE() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function HEAD() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
export async function OPTIONS() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
