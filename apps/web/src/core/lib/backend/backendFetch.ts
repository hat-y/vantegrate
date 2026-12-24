import http from 'node:http';
import https from 'node:https';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { resolvePublicHost } from './publicHost';

/**
 * Single server-side entry point to the backend (BFF routes and RSC helpers).
 *
 * It sends the PUBLIC host of the incoming request as `Host` so the backend
 * can resolve the tenant from the subdomain (D5; see `publicHost.ts` for the
 * X-Forwarded-Host trust assumption).
 *
 * Transport: Node's global `fetch` (undici) silently DROPS a `Host` override
 * (verified on Node 24: the server receives the URL's host), and `undici`
 * itself is not an importable dependency. So whenever the public host differs
 * from the URL's host the request goes through `node:http(s)`, which honors
 * it; when no override is needed (same host, or no host known) plain `fetch`
 * is used. Both paths return a standard `Response`.
 */

export type HostSource = Request | Headers | null | undefined;

export interface BackendFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
}

async function incomingHeaders(source: HostSource): Promise<Headers | null> {
  if (source instanceof Headers) return source;
  if (source) return source.headers;
  // Ambient request (RSC / route handler without the request at hand).
  try {
    const { headers } = await import('next/headers');
    return await headers();
  } catch {
    // Outside a request scope (build, tests): there is no tenant to forward.
    return null;
  }
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function requestViaNodeHttp(
  url: URL,
  init: BackendFetchInit,
  host: string,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (init.signal?.aborted) return reject(abortError());
    const lib = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) {
      if (k.toLowerCase() !== 'host') headers[k] = v;
    }
    headers.host = host;
    if (init.body !== undefined) {
      headers['content-length'] = String(Buffer.byteLength(init.body));
    }
    const req = lib.request(
      url,
      { method: init.method ?? 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) v.forEach((x) => out.append(k, x));
            else if (v !== undefined) out.set(k, v);
          }
          const status = res.statusCode ?? 502;
          resolve(
            new Response(NULL_BODY_STATUS.has(status) ? null : Buffer.concat(chunks), {
              status,
              headers: out,
            }),
          );
        });
      },
    );
    const onAbort = () => req.destroy(abortError());
    init.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => init.signal?.removeEventListener('abort', onAbort));
    req.on('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

/**
 * @param source incoming request / its headers; omit (null) to use the
 *               ambient Next request context.
 * @param path   backend path including `/api/...` and any query string.
 */
export async function backendFetch(
  source: HostSource,
  path: string,
  init: BackendFetchInit = {},
): Promise<Response> {
  const url = new URL(`${resolveBackBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`);
  const incoming = await incomingHeaders(source);
  const host = incoming ? resolvePublicHost(incoming) : null;
  // The limits per address count people, not this server. The API reads it only when this server
  // is in its TRUSTED_PROXIES, and Caddy has already replaced whatever the client sent.
  const from = incoming?.get('x-forwarded-for');
  const headers = from ? { ...init.headers, 'X-Forwarded-For': from } : init.headers;

  if (host && host !== url.host) {
    return requestViaNodeHttp(url, { ...init, headers }, host);
  }
  return fetch(url.toString(), {
    method: init.method,
    headers,
    body: init.body as BodyInit | undefined,
    signal: init.signal,
    cache: 'no-store',
  });
}
