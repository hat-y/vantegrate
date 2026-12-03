import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeObjectsRequest,
  buildUpstreamUrl,
} from '../../../objects/_shared';

// ---------------------------------------------------------------------------
// /api/admin/custom-objects/[...path]  —  BFF proxy for admin lifecycle.
//
// Same forwarding semantics as /api/objects/[...path] but mounted under
// /api/admin/custom-objects.  No consumers in MVP — left as a forward-
// compatible seam for the follow-up "Objetos" admin tab.
//
// Allowlist: GET, POST, PATCH.  PUT/HEAD/OPTIONS → 405.
// ---------------------------------------------------------------------------

const TIMEOUT_MS = 60_000;

// Admin proxy uses a narrower allowlist: no DELETE in MVP.
function isAdminPathAllowed(method: string): boolean {
  return method === 'GET' || method === 'POST' || method === 'PATCH';
}

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeObjectsRequest();
  if (!auth.ok) return auth.response;

  if (!isAdminPathAllowed(req.method)) {
    console.warn('[admin-bff] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }

  const upstreamUrl = buildUpstreamUrl(req, pathSegments, '/api/admin/custom-objects');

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
    // 204 No Content must not carry a body in the NextResponse constructor
    const safeBody = upstreamRes.status === 204 ? null : responseBody;
    return new NextResponse(safeBody, {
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

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function PUT() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}

export async function DELETE() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
