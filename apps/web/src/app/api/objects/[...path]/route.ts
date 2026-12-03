import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeObjectsRequest,
  buildUpstreamUrl,
  isObjectsPathAllowed,
  resolveApiNameFromPath,
} from '../_shared';
import { requireCapability } from '@/custom/lib/permissions/requireCapability';
import { requireAppAccess } from '@/core/auth/requireAppAccess';
import { CustomObjectError } from '@/custom/types/customObjects';

/**
 * /api/objects/[...path]  --  BFF proxy for the custom-objects data plane.
 *
 * Forwards GET/POST/PATCH/DELETE to ${BACK_URL}/api/objects/* preserving:
 *   - vantegrate_session -> Authorization: Bearer
 *   - query string verbatim
 *   - JSON body verbatim
 *   - 60s timeout (AbortController)
 *   - Cache-Control: no-store on every response
 *
 * Permission enforcement (defense in depth):
 *   - `requireCapability` is called BEFORE any upstream call.
 *   - GET missing read -> 404 OBJECT_NOT_FOUND (existence-leak prevention).
 *   - POST/PATCH/DELETE missing the matching capability -> 403 FORBIDDEN.
 *   - At record-level paths, OBJECT_NOT_FOUND is mapped to RECORD_NOT_FOUND
 *     so the client cannot distinguish "table hidden" from "record missing".
 *
 * Status mapping:
 *   2xx          -> mirrored status + body
 *   401/404/409/422 -> forwarded verbatim (back-end error envelope)
 *   Network fail -> 502
 *   Timeout      -> 504
 */

const TIMEOUT_MS = 60_000;

type Capability = 'read' | 'create' | 'edit' | 'delete';

function methodToCapability(method: string): Capability | null {
  switch (method) {
    case 'GET':
      return 'read';
    case 'POST':
      return 'create';
    case 'PATCH':
      return 'edit';
    case 'DELETE':
      return 'delete';
    default:
      return null;
  }
}

/**
 * The catch-all path always includes the apiName as the first segment.
 * Record-level paths are paths containing `records/<id>`.
 */
function isRecordLevelPath(pathSegments: string[]): boolean {
  return pathSegments.includes('records') && pathSegments.length >= 3;
}

function permissionErrorToResponse(err: unknown, recordLevel: boolean): NextResponse {
  // Duck-type the CustomObjectError contract so mocks and real errors
  // share the same handling path.
  if (err && typeof err === 'object' && 'code' in err && 'statusCode' in err) {
    const statusCode = Number((err as { statusCode?: unknown }).statusCode) || 500;
    const code = String((err as { code?: unknown }).code ?? 'UNKNOWN');
    const message = (err as { message?: unknown }).message ?? '';
    const finalStatus = code === 'OBJECT_NOT_FOUND' && recordLevel ? 404 : statusCode;
    const finalCode = code === 'OBJECT_NOT_FOUND' && recordLevel ? 'RECORD_NOT_FOUND' : code;
    return NextResponse.json(
      {
        statusCode: finalStatus,
        error: finalStatus === 404 ? 'Not Found' : 'Forbidden',
        message,
        code: finalCode,
      },
      { status: finalStatus },
    );
  }
  return NextResponse.json(
    { error: 'Backend: error de autorizacion.' },
    { status: 500 },
  );
}

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeObjectsRequest();
  if (!auth.ok) return auth.response;

  if (!isObjectsPathAllowed(req.method)) {
    console.warn('[objects-bff] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Metodo no permitido.' }, { status: 405 });
  }

  // Permission check BEFORE any upstream call (defense in depth).
  let apiName: string;
  try {
    apiName = resolveApiNameFromPath(pathSegments);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: reason }, { status: 400 });
  }

  const capability = methodToCapability(req.method);
  if (!capability) {
    return NextResponse.json({ error: 'Metodo no permitido.' }, { status: 405 });
  }

  try {
    await requireAppAccess('sellium');
    await requireCapability({ apiName, capability });
  } catch (err) {
    return permissionErrorToResponse(err, isRecordLevelPath(pathSegments));
  }

  const upstreamUrl = buildUpstreamUrl(req, pathSegments, '/api/objects');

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
          ? 'Backend: el servicio no respondio a tiempo.'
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

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function PUT() {
  return NextResponse.json({ error: 'Metodo no permitido.' }, { status: 405 });
}
