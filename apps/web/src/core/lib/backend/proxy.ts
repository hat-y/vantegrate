import { NextResponse } from 'next/server';
import { backendFetch, type HostSource } from './backendFetch';
import { adaptProblemResponse } from './problem';
import { REFRESH_COOKIE_NAME } from '@/core/auth/session-cookie';
import {
  clearSessionCookies,
  readCookie,
  refreshSession,
  sessionCookieHeader,
  setSessionCookies,
  type SessionTokens,
} from '@/core/auth/sessionTokens';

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
 *  - maps timeouts to 504 and network failures to 502;
 *  - when the backend answers 401 and the request carries the refresh cookie,
 *    refreshes the session ONCE and retries; the rotated cookies ride on the
 *    response, a refused refresh clears them (the 401 is relayed either way).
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
  timeout: 'El servidor no respondió a tiempo.',
  unreachable: 'No se pudo contactar el servidor.',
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
  /**
   * Binary request body (e.g. a multipart upload) relayed byte for byte with `bodyContentType`
   * (the boundary included). Takes precedence over `bodyText`.
   */
  bodyBytes?: Uint8Array;
  bodyContentType?: string;
  /**
   * Relay a non-JSON success body (a file or an export) as bytes with the upstream
   * `Content-Type` and `Content-Disposition`, instead of coercing it to JSON text.
   */
  binary?: boolean;
  /** Query string including `?`; taken from `source.url` when omitted. */
  search?: string;
  timeoutMs?: number;
  messages?: ProxyErrorMessages;
  /**
   * Forward the refresh cookie too: the API tells by it which session is asking. Only for the
   * routes that need it. When the API's answer drops that cookie (the session closed itself),
   * the session cookies are cleared here.
   */
  withRefresh?: boolean;
  /**
   * Whether a 401 is about something other than the session token (a wrong password): the request
   * is then not replayed with a refreshed session.
   */
  refuses401?: (answer: Response) => Promise<boolean>;
}

const CONDITIONAL_HEADERS = ['if-match', 'if-none-match'] as const;

export async function proxyToBackend(opts: ProxyOptions): Promise<NextResponse> {
  const { source, method } = opts;
  const messages = opts.messages ?? DEFAULT_MESSAGES;

  // Every catch-all BFF ends here. A dot segment survives encodeURIComponent and URL resolution
  // would collapse it, so a path authorized for one backend route could reach another.
  if (opts.path.split('/').some((s) => s === '.' || s === '..' || /^%2e(%2e)?$/i.test(s))) {
    return NextResponse.json({ error: 'Ruta inválida.' }, { status: 400 });
  }

  let bodyText = opts.bodyText;
  if (opts.bodyBytes === undefined && bodyText === undefined && source && method !== 'GET' && method !== 'HEAD') {
    bodyText = await source.text();
  }
  const search = opts.search ?? (source ? new URL(source.url).search : '');

  const headers: Record<string, string> = {};
  if (opts.cookieHeader) headers.Cookie = opts.cookieHeader;
  const refreshValue = source ? readCookie(source, REFRESH_COOKIE_NAME) : undefined;
  const withRefresh = (cookie: string, value: string) =>
    opts.withRefresh ? `${cookie}; ${REFRESH_COOKIE_NAME}=${encodeURIComponent(value)}` : cookie;
  if (opts.withRefresh && refreshValue && headers.Cookie) headers.Cookie = withRefresh(headers.Cookie, refreshValue);
  if (opts.bodyBytes !== undefined) {
    headers['Content-Type'] = opts.bodyContentType ?? 'application/octet-stream';
  } else if (bodyText) {
    headers['Content-Type'] = 'application/json';
  }
  for (const name of CONDITIONAL_HEADERS) {
    const value = source?.headers.get(name);
    if (value) headers[name] = value;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    const send = (h: Record<string, string>) =>
      backendFetch(source, `${opts.path}${search}`, {
        method,
        headers: h,
        body: opts.bodyBytes ?? (bodyText || undefined),
        signal: controller.signal,
      });
    let raw = await send(headers);
    let rotated: SessionTokens | null = null;
    let refreshRefused = false;
    const notTheToken = async (answer: Response) =>
      answer.status === 401 && !!(await opts.refuses401?.(answer.clone()));
    if (!(await notTheToken(raw)) && raw.status === 401 && refreshValue) {
      const outcome = await refreshSession(source, refreshValue);
      if (outcome.ok) {
        rotated = outcome.tokens;
        const cookie = sessionCookieHeader(outcome.tokens.accessToken);
        raw = await send({ ...headers, Cookie: withRefresh(cookie, outcome.tokens.refreshToken) });
        await notTheToken(raw);
      } else {
        refreshRefused = outcome.rejected;
      }
    }
    const dropped =
      !!opts.withRefresh && raw.headers.getSetCookie().some((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=;`));
    const upstream = await adaptProblemResponse(raw);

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
    const upstreamType = upstream.headers.get('Content-Type') ?? '';
    const isJson =
      upstreamType.startsWith('application/json') ||
      upstreamType.startsWith('application/problem+json');
    if (opts.binary && upstream.ok && upstream.status !== 204 && !isJson) {
      out.set('Content-Type', upstreamType || 'application/octet-stream');
      // What the browser needs of a file: its name and, for an export, how many documents it holds.
      for (const name of ['Content-Disposition', 'X-Arconte-Exported-Count']) {
        const value = upstream.headers.get(name);
        if (value) out.set(name, value);
      }
      const bytes = await upstream.arrayBuffer();
      const file = new NextResponse(bytes, { status: upstream.status, headers: out });
      if (rotated) setSessionCookies(file, rotated);
      return file;
    }
    const text = await upstream.text();
    const response = new NextResponse(upstream.status === 204 ? null : text, {
      status: upstream.status,
      headers: out,
    });
    if (dropped) clearSessionCookies(response);
    else if (rotated) setSessionCookies(response, rotated);
    else if (refreshRefused) clearSessionCookies(response);
    return response;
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
