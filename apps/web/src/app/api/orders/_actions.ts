import { NextResponse, type NextRequest } from 'next/server';
import { requireAppAccess } from '@/core/auth/requireAppAccess';
import { proxyToBackend } from '@/core/lib/backend/proxy';
import { isOrderAction, sqlOrderActionPath } from '@/core/lib/registry/sqlOrderHelpers';
import { fetchEffectiveGrants } from '@/custom/lib/permissions/fetchEffectiveGrants';
import { errorCopyForCode } from '@/custom/lib/errors/errorCopy';
import { authorizeObjectsRequest } from '../objects/_shared';

/**
 * BFF for the seven Order actions (T57): `POST /api/orders/:id/actions/:action` ->
 * `POST /api/v1/objects/Order/records/:id/actions/:action`.
 *
 * Order of answers: session 401 -> unknown action 404 -> app access -> capability 403 (Rust needs
 * `orders:edit`, plus `orders:modify_all` for rollback; the objects BFF would ask for `create`
 * on POST, which is wrong here) -> proxy. A /me failure denies (fail-closed). Error bodies keep
 * their `code`, and known codes get Spanish `message`/`error` (STOCK_INSUFFICIENT,
 * INVALID_STATE_TRANSITION, ...).
 */

const TIMEOUT_MS = 60_000;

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
    return new NextResponse(text, { status: res.status, headers: res.headers });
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

  let grants: readonly string[];
  try {
    await requireAppAccess('sellium');
    grants = await fetchEffectiveGrants(auth.cookieHeader);
  } catch (err) {
    const status = Number((err as { statusCode?: unknown })?.statusCode ?? (err as { status?: unknown })?.status);
    const code = (err as { code?: unknown })?.code;
    if (status === 401) return fail(401, 'UNAUTHORIZED', 'No autorizado.');
    if (status === 403) {
      return fail(403, typeof code === 'string' ? code : 'FORBIDDEN', (err as Error).message);
    }
    return fail(503, 'PERMISSIONS_UNAVAILABLE', 'No se pudieron cargar tus permisos. Intentá de nuevo.');
  }
  if (!grants.includes('orders:edit') || (action === 'rollback' && !grants.includes('orders:modify_all'))) {
    return fail(403, 'FORBIDDEN', 'No tenés permisos para realizar esta acción.');
  }

  const hasBody = action === 'add-item' || action === 'remove-item';
  const res = await proxyToBackend({
    source: req,
    path: `/api/v1${sqlOrderActionPath(id, action)}`,
    search: '',
    method: 'POST',
    cookieHeader: auth.cookieHeader,
    bodyText: hasBody ? await req.text() : '',
    timeoutMs: TIMEOUT_MS,
    messages: {
      timeout: 'Backend: el servicio no respondió a tiempo.',
      unreachable: 'Backend: no se pudo contactar el servicio.',
    },
  });
  return localize(res);
}
