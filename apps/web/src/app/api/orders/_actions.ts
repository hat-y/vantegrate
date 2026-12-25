import { NextResponse, type NextRequest } from 'next/server';
import { proxyToBackend } from '@/core/lib/backend/proxy';
import { isOrderAction, sqlOrderActionPath } from '@/core/lib/registry/sqlOrderHelpers';
import { fetchEffectiveGrants } from '@/core/lib/permissions/fetchEffectiveGrants';
import { errorCopyForCode } from '@/core/lib/errors/errorCopy';
import { errorText } from '@/core/lib/errors/userError';
import { authorizeObjectsRequest } from '../objects/_shared';

/**
 * BFF for the eight Order actions (T57): `POST /api/orders/:id/actions/:action` ->
 * `POST /api/v1/objects/Order/records/:id/actions/:action`.
 *
 * Order of answers: session 401 -> unknown action 404 -> for the lines, capability 403
 * (`orders:edit`; the objects BFF would ask for `create` on POST, which is wrong here) -> proxy.
 * A /me failure denies them (fail-closed). The status steps have their own grant each, which only
 * the backend judges. Error bodies keep
 * their `code`, and known codes get Spanish `message`/`error` (STOCK_INSUFFICIENT,
 * INVALID_STATE_TRANSITION, ...).
 */

const TIMEOUT_MS = 60_000;
/** They change the lines: editing the order. */
const LINE_ACTIONS: ReadonlySet<string> = new Set(['add-item', 'remove-item', 'set-qty']);

function fail(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { statusCode: status, error: message, message, code },
    { status },
  );
}

async function localize(res: NextResponse): Promise<NextResponse> {
  if (res.ok) return res;
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail(res.status, 'INTERNAL_ERROR', errorText({ status: res.status }));
  }
  const code =
    parsed && typeof parsed === 'object' ? (parsed as { code?: unknown }).code : undefined;
  const copy = typeof code === 'string' ? errorCopyForCode(code) : undefined;
  const body =
    copy && parsed && typeof parsed === 'object'
      ? { ...(parsed as object), message: copy, error: copy }
      : parsed;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  return new NextResponse(JSON.stringify(body), { status: res.status, headers });
}

export async function handleOrderAction(
  req: NextRequest,
  id: string,
  action: string,
): Promise<NextResponse> {
  const auth = await authorizeObjectsRequest();
  if (!auth.ok) return auth.response;

  if (!isOrderAction(action)) {
    return fail(404, 'ACTION_NOT_FOUND', 'Acción no encontrada.');
  }
  if (!id || id === '.' || id === '..') {
    return fail(400, 'VALIDATION', 'Ruta inválida.');
  }

  if (LINE_ACTIONS.has(action)) {
    let grants: readonly string[];
    try {
      grants = await fetchEffectiveGrants(auth.cookieHeader);
    } catch (err) {
      const status = Number((err as { statusCode?: unknown })?.statusCode ?? (err as { status?: unknown })?.status);
      const code = (err as { code?: unknown })?.code;
      if (status === 401) return fail(401, 'UNAUTHORIZED', 'No autorizado.');
      if (status === 403) {
        return fail(403, typeof code === 'string' ? code : 'FORBIDDEN', errorText({ status: 403 }));
      }
      return fail(503, 'PERMISSIONS_UNAVAILABLE', 'No se pudieron cargar tus permisos. Intentá de nuevo.');
    }
    if (!grants.includes('orders:edit')) {
      return fail(403, 'FORBIDDEN', 'No tenés permisos para realizar esta acción.');
    }
  }

  // `cancel` may carry its reason; the other status actions send nothing.
  const hasBody =
    action === 'cancel' || action === 'add-item' || action === 'remove-item' || action === 'set-qty';
  const res = await proxyToBackend({
    source: req,
    path: `/api/v1${sqlOrderActionPath(id, action)}`,
    search: '',
    method: 'POST',
    cookieHeader: auth.cookieHeader,
    bodyText: hasBody ? await req.text() : '',
    timeoutMs: TIMEOUT_MS,
    messages: {
      timeout: 'El servidor no respondió a tiempo.',
      unreachable: 'No se pudo contactar el servidor.',
    },
  });
  return localize(res);
}
