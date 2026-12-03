/**
 * `/api/comparator/[...path]` — catch-all proxy for the upstream comparator
 * feature.
 *
 * Why a catch-all:
 *   The upstream exposes ~12 endpoints under `/comparator/*` (see
 *   `comparatorBackend.ts`). Re-emitting each as a sibling route file
 *   is mechanical but adds 12 files that do the same thing. Instead we
 *   forward everything through this single dynamic-segment handler.
 *
 * Behavior:
 *   - Reads `vantegrate_session` and verifies it (same pattern as the
 *     existing `/api/chat/*` handlers).
 *   - `GET`, `POST`, and `PATCH` are forwarded to the upstream as-is.
 *     `PUT`, `DELETE`, `HEAD`, and `OPTIONS` return 405 (the comparator
 *     backend does not expose them today; loosen as needed).
 *   - Forwards the request body and the path to the upstream verbatim.
 *   - Streams back the upstream status + body unchanged so the UI sees
 *     exactly what the backend said.
 *   - Sets `Cache-Control: no-store` to keep history fresh.
 *
 * Error mapping:
 *   - Upstream non-2xx → pass through the original status + body.
 *   - Timeout / network error → 502 with a small JSON envelope.
 *   - Missing/invalid session → 401.
 *   - Disallowed method or non-allowlisted path → 405.
 */

import { NextRequest, NextResponse } from 'next/server';
import { authorizeComparatorRequest } from '../_shared';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';

// Upstream `judge/flow` (gemini-2.5-pro) commonly lands between 8 and 12 s
// and can spike further with long transcripts, so we give the proxy a
// comfortable margin over the backend's chatCompletions ceiling (120 s).
const TIMEOUT_MS = 60_000;

function upstreamBaseUrl(): string {
  // Host-only base URL; this proxy owns the `/comparator/...` prefix.
  // `resolveBackBaseUrl` strips a trailing `/api` from misconfigured env
  // values (see `backBaseUrl.ts`).
  return resolveBackBaseUrl();
}

function buildUpstreamUrl(req: NextRequest, pathSegments: string[]): string {
  const base = upstreamBaseUrl();
  const tail = pathSegments.map((s) => encodeURIComponent(s)).join('/');
  const url = new URL(`${base}/api/comparator/${tail}`);
  // Forward query string verbatim — the upstream uses limit/beforeTs/bankRunId.
  req.nextUrl.searchParams.forEach((value, key) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

/**
 * Per-method path allowlist. Defense in depth: the upstream is the
 * authoritative authz gate (today: JWT-only; admin/role enforcement is a
 * follow-up tracked in the PR for the backend side), but the catch-all
 * proxy would otherwise forward `PATCH` to any `/comparator/*` path the
 * upstream happens to accept, broadening the surface. Today the only
 * PATCH the upstream exposes for the comparator is
 * `PATCH /comparator/models/:modelId/role`; loosen as more PATCH routes
 * are added.
 */
function isPathAllowed(method: string, pathSegments: string[]): boolean {
  if (method === 'GET' || method === 'POST') return true;
  if (method === 'PATCH') {
    if (pathSegments.length !== 3) return false;
    if (pathSegments[0] !== 'models') return false;
    if (pathSegments[2] !== 'role') return false;
    if (pathSegments[1].length === 0) return false;
    return true;
  }
  return false;
}

async function proxy(req: NextRequest, pathSegments: string[]) {
  const auth = await authorizeComparatorRequest();
  if (!auth.ok) return auth.response;

  if (!isPathAllowed(req.method, pathSegments)) {
    // Defense in depth + ops visibility: when the allowlist rejects
    // a request we want to know in prod logs so a stale gate is
    // obvious, not silent. Method + path snippets only — no body.
    console.warn(
      '[comparator-proxy] rejected:',
      req.method,
      pathSegments.join('/'),
    );
    return NextResponse.json(
      { error: 'Método o ruta no permitida.' },
      { status: 405 },
    );
  }

  const upstreamUrl = buildUpstreamUrl(req, pathSegments);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  // Read the body once so we can forward it. For GET there's no body; the
  // .text() call returns "".
  let bodyText = '';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    bodyText = await req.text();
  }

  try {
    const headers: Record<string, string> = {
      Cookie: auth.cookieHeader,
    };
    if (bodyText) {
      headers['Content-Type'] = 'application/json';
    }

    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: bodyText || undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    // Pass-through: copy upstream status + body verbatim. Use a fresh
    // Headers object so we can drop hop-by-hop headers and stamp our own.
    const responseHeaders = new Headers();
    responseHeaders.set('Cache-Control', 'no-store');
    const upstreamContentType = upstreamRes.headers.get('Content-Type');
    const isJsonContentType =
      !!upstreamContentType &&
      (upstreamContentType.startsWith('application/json') ||
        upstreamContentType.startsWith('application/problem+json'));

    const responseBody = await upstreamRes.text();

    // Defense in depth: detect upstream bodies that are NOT JSON
    // (HTML error pages leaked through a CDN/auth wall, plain-text
    // middleware responses, etc.) and replace them with a JSON
    // envelope. The browser-side client at
    // `src/custom/components/sellium/comparator/api.ts` runs
    // `JSON.parse(text)` on every 2xx body, so passing an HTML body
    // through as `application/json` would crash with `SyntaxError`
    // and bubble up unhandled into the React effect.
    //
    // Two signals:
    //   1. `upstreamContentType` is missing or doesn't start with
    //      `application/json` / `application/problem+json` (primary).
    //   2. The body starts with an HTML marker even when Content-Type
    //      lies (defense in depth for misconfigured CDNs).
    const looksLikeHtml = /^\s*<(?:!doctype|html|body)/i.test(responseBody);
    const isNonJsonResponse =
      responseBody.length > 0 && (!isJsonContentType || looksLikeHtml);

    if (isNonJsonResponse) {
      // Ops visibility: a leaked HTML body usually means the upstream
      // is down or a CDN/auth wall is intercepting the request. We
      // log method + URL + status so logs can be correlated.
      console.warn(
        '[comparator-proxy] upstream returned HTML:',
        req.method,
        upstreamUrl,
        upstreamRes.status,
      );
      // Preserve upstream 4xx/5xx status when it's a valid HTTP code
      // (so the browser sees the same failure category); fall back to
      // 502 when the upstream lies (e.g. a 2xx with HTML body).
      const status =
        upstreamRes.status >= 400 && upstreamRes.status < 600
          ? upstreamRes.status
          : 502;
      return NextResponse.json(
        {
          error: 'Comparador: el backend devolvió una respuesta no-JSON.',
          detail: responseBody.slice(0, 200),
        },
        { status },
      );
    }

    // JSON pass-through: forward upstream Content-Type verbatim when
    // it's JSON-shaped; otherwise stamp a clean `application/json`
    // (covers the empty-body case where Content-Type is missing).
    if (isJsonContentType && upstreamContentType) {
      responseHeaders.set('Content-Type', upstreamContentType);
    } else {
      responseHeaders.set('Content-Type', 'application/json');
    }
    return new NextResponse(responseBody, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  } catch (err: unknown) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return NextResponse.json(
      {
        error: isAbort
          ? 'Comparador: el backend no respondió a tiempo.'
          : 'Comparador: no se pudo contactar el backend.',
      },
      { status: isAbort ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

/**
 * PATCH — used today for `PATCH /comparator/models/:modelId/role` (admin
 * promote/demote of catalog models from the comparator UI). Forwarded
 * verbatim to the upstream after a per-method path allowlist gate; the
 * internal `proxy(req, pathSegments)` already handles non-GET bodies.
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  return proxy(req, path ?? []);
}

export async function PUT() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}

export async function DELETE() {
  return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
}
