/**
 * RFC 9457 adapter (ADR-0001 D2), used by every BFF route that relays backend errors. Frontend
 * callers read `{statusCode, error, message, code, errors?}`.
 *
 * Nothing internal leaves the BFF: `message`, `error` and `detail` are the translator's Spanish
 * text, `errors[].detail` is gated, `title`, `instance` and `traceId` are dropped (the trace id of
 * a server failure goes to the server log). A failed answer that is not a problem is rewritten.
 * Success answers and legacy JSON envelopes below 500 are returned as the very same object.
 */

import { errorText, parseProblem, safeFieldDetail, type ProblemBody } from '@/core/lib/errors/userError';

function mediaType(res: Response): string {
  return res.headers?.get('content-type')?.toLowerCase().split(';')[0].trim() ?? '';
}

function gated(list: unknown, key: 'detail' | 'message'): unknown {
  if (!Array.isArray(list)) return undefined;
  return list.map((item: unknown) => {
    const entry = (item ?? {}) as ProblemBody;
    const text = entry[key];
    return typeof text === 'string' ? { ...entry, [key]: safeFieldDetail(text) } : entry;
  });
}

export async function adaptProblemResponse(res: Response): Promise<Response> {
  const type = mediaType(res);
  const isProblem = type === 'application/problem+json';
  const failed = res.status >= 400;
  if (!isProblem && (!failed || (res.status < 500 && type === 'application/json'))) return res;

  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.set('content-type', 'application/json');

  const problem = (isProblem ? parseProblem(await res.text()) : null) ?? {};
  const {
    title: _title,
    detail,
    instance: _instance,
    traceId,
    message: _message,
    errors,
    issues,
    ...rest
  } = problem;
  const status = typeof problem.status === 'number' ? problem.status : res.status;
  const message = errorText({ status: status || res.status, code: problem.code, detail });
  if (res.status >= 500) {
    console.error('[bff] backend failure', { status: res.status, code: problem.code, traceId });
  }

  const adapted: ProblemBody = {
    ...rest,
    statusCode: status,
    message,
    error: message,
    ...(detail !== undefined ? { detail: message } : {}),
    ...(errors !== undefined ? { errors: gated(errors, 'detail') } : {}),
    ...(issues !== undefined ? { issues: gated(issues, 'message') } : {}),
  };
  return new Response(JSON.stringify(adapted), { status: res.status, headers });
}
