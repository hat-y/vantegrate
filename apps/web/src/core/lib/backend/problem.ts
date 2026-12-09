/**
 * RFC 9457 adapter (ADR-0001 D2). The Rust backend answers errors as
 * `application/problem+json`; frontend callers still read the TS envelope
 * `{statusCode, error, message, code, ...}`. This is the one place that
 * converts between them, used by every BFF route that relays backend errors.
 *
 *   detail -> message (title when detail is absent)
 *   title  -> error,  status -> statusCode
 *   every other member (code, type, instance, traceId, errors[], ...) is kept.
 *
 * Non-problem responses are returned as the very same object, unread.
 */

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
    message: detail ?? title ?? 'Error',
  };
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(adapted), { status: res.status, headers });
}
