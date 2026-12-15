import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { resolvePublicHost } from '@/core/lib/backend/publicHost';

/**
 * Streaming twin of `backendFetch` for the VantiOS BFF.
 *
 * `backendFetch` collects the whole upstream body when it has to override `Host` (the usual case:
 * the tenant subdomain differs from the backend URL), which would turn an SSE run into one
 * buffered blob. Here the upstream body is handed to the caller as a live stream in both
 * transports, and aborting `signal` tears the upstream request down.
 */
export interface StreamBackendInit {
  method: string;
  headers: Record<string, string>;
  /** Text (JSON) or raw bytes (a multipart file upload). */
  body?: string | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function toHeaders(raw: http.IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) v.forEach((x) => out.append(k, x));
    else if (v !== undefined) out.set(k, v);
  }
  return out;
}

function viaNodeHttp(url: URL, init: StreamBackendInit, host: string): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (init.signal?.aborted) return reject(abortError());
    const lib = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers)) {
      if (k.toLowerCase() !== 'host') headers[k] = v;
    }
    headers.host = host;
    if (init.body !== undefined) {
      headers['content-length'] = String(
        typeof init.body === 'string' ? Buffer.byteLength(init.body) : init.body.byteLength,
      );
    }
    const req = lib.request(url, { method: init.method, headers }, (res) => {
      const status = res.statusCode ?? 502;
      const onAbort = () => res.destroy(abortError());
      init.signal?.addEventListener('abort', onAbort, { once: true });
      res.on('close', () => init.signal?.removeEventListener('abort', onAbort));
      const body = NULL_BODY_STATUS.has(status)
        ? null
        : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
      resolve(new Response(body, { status, headers: toHeaders(res.headers) }));
    });
    const onAbort = () => req.destroy(abortError());
    init.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => init.signal?.removeEventListener('abort', onAbort));
    req.on('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

export async function streamBackend(
  source: Request,
  path: string,
  init: StreamBackendInit,
): Promise<Response> {
  const url = new URL(`${resolveBackBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`);
  const host = resolvePublicHost(source.headers);
  if (host && host !== url.host) return viaNodeHttp(url, init, host);
  return fetch(url.toString(), {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
    cache: 'no-store',
  });
}
