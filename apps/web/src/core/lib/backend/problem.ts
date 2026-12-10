/**
 * RFC 9457 adapter (ADR-0001 D2). The Rust backend answers errors as
 * `application/problem+json`; frontend callers still read the TS envelope
 * `{statusCode, error, message, code, ...}`. This is the one place that
 * converts between them, used by every BFF route that relays backend errors.
 *
 *   detail -> message (when detail is absent: the Spanish copy of `code`, else the Spanish
 *             copy of the HTTP status; the English backend `title` never becomes the message)
 *   title  -> error,  status -> statusCode
 *   every other member (code, type, instance, traceId, errors[], ...) is kept.
 *
 * Non-problem responses are returned as the very same object, unread.
 */

import { errorCopyForCode } from '@/core/lib/errors/errorCopy';

const STATUS_COPY_ES: Record<number, string> = {
  400: 'La solicitud no es válida.',
  401: 'Tu sesión venció. Iniciá sesión de nuevo.',
  403: 'No tenés permisos para realizar esta acción.',
  404: 'No se encontró lo que buscabas.',
  405: 'Esta acción no está permitida.',
  409: 'La acción entra en conflicto con el estado actual. Recargá e intentá de nuevo.',
  412: 'Los datos cambiaron desde que los abriste. Recargá e intentá de nuevo.',
  422: 'Revisá los datos ingresados.',
  429: 'Hiciste demasiados intentos. Esperá un momento e intentá de nuevo.',
  500: 'Ocurrió un error en el servidor. Intentá de nuevo.',
  502: 'No se pudo contactar el servidor. Intentá de nuevo.',
  503: 'El servidor no está disponible por el momento. Intentá de nuevo.',
  504: 'El servidor no respondió a tiempo. Intentá de nuevo.',
};

const GENERIC_COPY_ES = 'Ocurrió un error. Intentá de nuevo.';

function fallbackMessage(code: unknown, status: number): string {
  if (typeof code === 'string') {
    const copy = errorCopyForCode(code);
    if (copy !== undefined) return copy;
  }
  return Object.prototype.hasOwnProperty.call(STATUS_COPY_ES, status)
    ? STATUS_COPY_ES[status]
    : GENERIC_COPY_ES;
}

function isProblem(res: Response): boolean {
  const ct = res.headers?.get('content-type');
  return !!ct && ct.toLowerCase().split(';')[0].trim() === 'application/problem+json';
}

export async function adaptProblemResponse(res: Response): Promise<Response> {
  if (!isProblem(res)) return res;

  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete('content-length');

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(text, { status: res.status, headers });
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return new Response(text, { status: res.status, headers });
  }

  const problem = parsed as Record<string, unknown>;
  const title = typeof problem.title === 'string' ? problem.title : undefined;
  const detail = typeof problem.detail === 'string' ? problem.detail : undefined;
  const status = typeof problem.status === 'number' ? problem.status : res.status;

  const adapted: Record<string, unknown> = {
    ...problem,
    statusCode: status,
    ...(title !== undefined ? { error: title } : {}),
    message: detail ?? fallbackMessage(problem.code, status),
  };
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(adapted), { status: res.status, headers });
}
