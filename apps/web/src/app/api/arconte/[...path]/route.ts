import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '../../core/_shared';
import { requireAppAccess } from '@/core/auth/requireAppAccess';
import { userMessage } from '@/core/lib/errors/userError';
import { CustomObjectError } from '@/core/types/customObjects';
import { isProxyMethod, proxyToBackend } from '@/core/lib/backend/proxy';

// Above the backend's longest n8n call (`N8N_ARCONTE_TIMEOUT_MS`, default 120 s): the fan-out
// answers once every model has finished or timed out.
const TIMEOUT_MS = 150_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB
// `POST documents/upload` (multipart): the API's own limit, 8 files of 4 MB plus the framing
// (`UPLOAD_BODY_LIMIT` of `vantegrate-core-types`); the API answers per file past that.
const MAX_UPLOAD_BYTES = 8 * 4 * 1024 * 1024 + 256 * 1024;
const TOO_LARGE_UPLOAD = {
  code: 'ARCONTE_BODY_TOO_LARGE',
  error: 'Los archivos son demasiado grandes. Máximo 4 MB por archivo.',
};


/** The two routes that answer a file: the stored original and the export. Anything else is JSON. */
function isFileResponse(method: string, segments: string[]): boolean {
  if (method === 'POST') return segments.length === 2 && segments[0] === 'documents' && segments[1] === 'export';
  return (
    method === 'GET' && segments.length === 3 && segments[0] === 'documents' && segments[2] === 'file'
  );
}

const APP_UNAVAILABLE = 'No se pudo verificar tu acceso. Intentá de nuevo.';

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
          error: { 401: 'Unauthorized', 503: 'Service Unavailable' }[err.statusCode] ?? 'Forbidden',
          message: userMessage(err, APP_UNAVAILABLE),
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

  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');

  // Multipart upload: relayed byte for byte (boundary included), never read as text.
  if (req.method === 'POST' && pathSegments.join('/') === 'documents/upload') {
    const declared = Number.parseInt(req.headers.get('Content-Length') ?? '', 10);
    if (declared > MAX_UPLOAD_BYTES) return NextResponse.json(TOO_LARGE_UPLOAD, { status: 413 });
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return NextResponse.json(TOO_LARGE_UPLOAD, { status: 413 });
    return proxyToBackend({
      source: req,
      path: `/api/v1/arconte/${tail}`,
      method: req.method,
      bodyBytes: bytes,
      bodyContentType: req.headers.get('Content-Type') ?? 'multipart/form-data',
      cookieHeader: auth.cookieHeader,
      timeoutMs: TIMEOUT_MS,
    });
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

  return proxyToBackend({
    source: req,
    path: `/api/v1/arconte/${tail}`,
    method: req.method,
    bodyText,
    // The stored original (`documents/{id}/file`) and the exports (`documents/export`) are files.
    binary: isFileResponse(req.method, pathSegments),
    cookieHeader: auth.cookieHeader,
    timeoutMs: TIMEOUT_MS,
  });
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  const segments = path ?? [];
  const res = await proxy(req, segments);
  const opensInBrowser =
    isFileResponse('GET', segments) && (req.headers.get('accept') ?? '').includes('text/html');
  return res.status >= 400 && opensInBrowser ? readableFailure(res) : res;
}

/** The viewer and «Abrir archivo» paint the answer as is: a person reads a sentence, not JSON. */
async function readableFailure(res: Response): Promise<Response> {
  const body: unknown = await res.json().catch(() => null);
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.set('content-type', 'text/plain; charset=utf-8');
  headers.set('cache-control', 'no-store');
  return new Response(userMessage(body, 'No se pudo abrir el archivo. Intentá de nuevo.'), {
    status: res.status,
    headers,
  });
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
