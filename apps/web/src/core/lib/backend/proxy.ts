import { NextResponse } from 'next/server';
import { backendFetch, type HostSource } from './backendFetch';
import { adaptProblemResponse } from './problem';

/**
 * Shared engine of every BFF pass-through route (`/api/core/*`,
 * `/api/objects/*`, `/api/admin/custom-objects/*`, `/api/arconte/*`,
 * `/api/setup/*`). Route files keep their own authorization and method
 * policy; this owns the wire behavior so it cannot drift:
 *
 *  - sends the public Host (tenant by subdomain) via `backendFetch`;
 *  - forwards body, query string, cookie and `If-Match` / `If-None-Match`;
 *  - returns status, body, `ETag` and `Location`, `Cache-Control: no-store`;
 *  - converts RFC 9457 problem+json to the shape the frontend reads;
 *  - maps timeouts to 504 and network failures to 502.
 */

/** Methods the generic proxies relay (D33 views need PUT/DELETE + If-Match). */
export const PROXY_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;

export function isProxyMethod(method: string): boolean {
  return (PROXY_METHODS as readonly string[]).includes(method);
}

export interface ProxyErrorMessages {
  timeout: string;
  unreachable: string;
}

const DEFAULT_MESSAGES: ProxyErrorMessages = {
  timeout: 'Backend: el servicio no respondió a tiempo.',
  unreachable: 'Backend: no se pudo contactar el servicio.',
};

export interface ProxyOptions {
  /** Request used for the public Host, the query string and request headers. */
  source: Request | null;
  /** Backend path WITHOUT query string, e.g. `/api/objects/Customer/records`. */
  path: string;
  method: string;
  cookieHeader: string;
  /** Body already read by the caller; read from `source` when omitted. */
  bodyText?: string;
  /** Query string including `?`; taken from `source.url` when omitted. */
  search?: string;
  timeoutMs?: number;
  messages?: ProxyErrorMessages;
}

const CONDITIONAL_HEADERS = ['if-match', 'if-none-match'] as const;

export async function proxyToBackend(opts: ProxyOptions): Promise<NextResponse> {
  const { source, method } = opts;
  const messages = opts.messages ?? DEFAULT_MESSAGES;

  let bodyText = opts.bodyText;
  if (bodyText === undefined && source && method !== 'GET' && method !== 'HEAD') {
    bodyText = await source.text();
  }
  const search = opts.search ?? (source ? new URL(source.url).search : '');

  const headers: Record<string, string> = {};
  if (opts.cookieHeader) headers.Cookie = opts.cookieHeader;
  if (bodyText) {
    headers['Content-Type'] = 'application/json';
  }
  for (const name of CONDITIONAL_HEADERS) {
    const value = source?.headers.get(name);
    if (value) headers[name] = value;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    const upstream = await adaptProblemResponse(
      await backendFetch(source, `${opts.path}${search}`, {
        method,
        headers,
        body: bodyText || undefined,
        signal: controller.signal,
      }),
    );

    const out = new Headers({ 'Cache-Control': 'no-store' });
    const ct = upstream.headers.get('Content-Type');
    out.set(
      'Content-Type',
      ct && (ct.startsWith('application/json') || ct.startsWith('application/problem+json'))
        ? ct
        : 'application/json',
    );
    for (const name of ['etag', 'location']) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    const text = await upstream.text();
    return new NextResponse(upstream.status === 204 ? null : text, {
      status: upstream.status,
      headers: out,
    });
  } catch (err: unknown) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return NextResponse.json(
      { error: isAbort ? messages.timeout : messages.unreachable },
      { status: isAbort ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
