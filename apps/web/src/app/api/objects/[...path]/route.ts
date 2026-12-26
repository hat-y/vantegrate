import { errorText } from '@/core/lib/errors/userError';
import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeObjectsRequest,
  buildUpstreamUrl,
  isObjectsPathAllowed,
  resolveApiNameFromPath,
} from '../_shared';
import { requireCapability } from '@/core/lib/permissions/requireCapability';
import { fetchEffectiveGrants } from '@/core/lib/permissions/fetchEffectiveGrants';
import { CustomObjectError } from '@/core/types/customObjects';
import { proxyToBackend } from '@/core/lib/backend/proxy';

/**
 * /api/objects/[...path]  --  BFF proxy for the custom-objects data plane.
 *
 * Forwards GET/POST/PATCH/PUT/DELETE to ${BACK_URL}/api/v1/objects/* preserving:
 *   - vantegrate_session -> Cookie
 *   - public Host (tenant by subdomain), If-Match/ETag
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
// `records/export` answers a file of up to 50.000 rows, built before the first byte goes out.
const EXPORT_TIMEOUT_MS = 200_000;

type Capability = 'read' | 'create' | 'edit' | 'delete';

/**
 * Views routes (`/<api>/views...`) need only object read in Rust (ADR D33):
 * the BFF must not demand create/edit/delete for them. Records keep theirs.
 */
function isViewsPath(pathSegments: string[]): boolean {
  return pathSegments[1] === 'views';
}

function methodToCapability(method: string, pathSegments: string[]): Capability | null {
  if (isViewsPath(pathSegments)) return 'read';
  switch (method) {
    case 'GET':
      return 'read';
    case 'POST':
      return 'create';
    case 'PATCH':
    case 'PUT':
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
    const finalStatus = code === 'OBJECT_NOT_FOUND' && recordLevel ? 404 : statusCode;
    const finalCode = code === 'OBJECT_NOT_FOUND' && recordLevel ? 'RECORD_NOT_FOUND' : code;
    return NextResponse.json(
      {
        statusCode: finalStatus,
        error: finalStatus === 404 ? 'Not Found' : 'Forbidden',
        message: errorText({
          status: finalStatus,
          code: finalCode,
          detail: (err as { message?: unknown }).message,
        }),
        code: finalCode,
      },
      { status: finalStatus },
    );
  }
  return NextResponse.json(
    { error: 'Error de autorización con el servidor.' },
    { status: 500 },
  );
}

/** A permission read that failed also denies, but says so instead of «sin permisos». */
async function permissionsUnreadable(cookieHeader: string): Promise<NextResponse | null> {
  try {
    await fetchEffectiveGrants(cookieHeader);
    return null;
  } catch (err) {
    const status = (err as { status?: unknown })?.status === 401 ? 401 : 503;
    const code = status === 401 ? 'UNAUTHORIZED' : 'PERMISSIONS_UNAVAILABLE';
    const message = errorText({ status, code });
    return NextResponse.json(
      {
        statusCode: status,
        error: status === 401 ? 'Unauthorized' : 'Service Unavailable',
        message,
        code,
      },
      { status },
    );
  }
}

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeObjectsRequest();
  if (!auth.ok) return auth.response;

  // Dot or empty segments would be collapsed by URL resolution upstream, so `<api>/views/../records`
  // could reach records while being authorized under the read-only views rule. Refuse them first.
  if (pathSegments.some((s) => s === '' || s === '.' || s === '..')) {
    return NextResponse.json({ error: 'Ruta inválida.' }, { status: 400 });
  }

  if (!isObjectsPathAllowed(req.method)) {
    console.warn('[objects-bff] rejected:', req.method, pathSegments.join('/'));
    return NextResponse.json({ error: 'Metodo no permitido.' }, { status: 405 });
  }

  // Permission check BEFORE any upstream call (defense in depth).
  let apiName: string;
  try {
    apiName = resolveApiNameFromPath(pathSegments);
  } catch {
    return NextResponse.json({ error: 'Ruta inválida.' }, { status: 400 });
  }

  const capability = methodToCapability(req.method, pathSegments);
  if (!capability) {
    return NextResponse.json({ error: 'Metodo no permitido.' }, { status: 405 });
  }

  try {
    await requireCapability({ apiName, capability });
  } catch (err) {
    return (
      (await permissionsUnreadable(auth.cookieHeader)) ??
      permissionErrorToResponse(err, isRecordLevelPath(pathSegments))
    );
  }

  const upstream = new URL(buildUpstreamUrl(req, pathSegments, '/api/v1/objects'));
  const exporting = req.method === 'GET' && pathSegments[1] === 'records' && pathSegments[2] === 'export';
  return proxyToBackend({
    source: req,
    path: upstream.pathname,
    search: upstream.search,
    method: req.method,
    cookieHeader: auth.cookieHeader,
    binary: exporting,
    timeoutMs: exporting ? EXPORT_TIMEOUT_MS : TIMEOUT_MS,
    messages: {
      timeout: 'El servidor no respondió a tiempo.',
      unreachable: 'No se pudo contactar el servidor.',
    },
  });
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

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}
