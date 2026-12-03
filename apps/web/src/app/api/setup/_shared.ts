import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { hasAdminClaims, verifyToken } from '@/core/auth/jwt';

/**
 * Shared auth + upstream helpers for Setup → Permisos BFF routes.
 * Admin-only: mirrors the /setup page gate.
 *
 * Stage 7B-2: returns the raw `Cookie:` header so callers can forward it
 * verbatim to the upstream. The legacy `{ ok: true, token }` contract is
 * gone — the refresh cookie is consumed only by `/api/auth/refresh`, not
 * by these setup routes.
 */

export async function authorizeSetupAdmin(): Promise<
  { ok: true; cookieHeader: string } | { ok: false; response: NextResponse }
> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }),
    };
  }
  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Token inválido.' }, { status: 401 }),
    };
  }
  if (!hasAdminClaims(decoded)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Se requiere rol admin.' }, { status: 403 }),
    };
  }
  return {
    ok: true,
    cookieHeader: `vantegrate_session=${sessionToken}`,
  };
}

export function upstreamBaseUrl(): string {
  const url = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  return url.replace(/\/$/, '');
}

const TIMEOUT_MS = 60_000;

export async function proxyToBack(opts: {
  cookieHeader: string;
  path: string;
  method: string;
  bodyText?: string;
}): Promise<NextResponse> {
  const url = `${upstreamBaseUrl()}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {
      Cookie: opts.cookieHeader,
    };
    if (opts.bodyText) headers['Content-Type'] = 'application/json';

    const upstreamRes = await fetch(url, {
      method: opts.method,
      headers,
      body: opts.bodyText || undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    const responseHeaders = new Headers();
    responseHeaders.set('Cache-Control', 'no-store');
    const contentType = upstreamRes.headers.get('Content-Type');
    if (
      contentType &&
      (contentType.startsWith('application/json') ||
        contentType.startsWith('application/problem+json'))
    ) {
      responseHeaders.set('Content-Type', contentType);
    } else {
      responseHeaders.set('Content-Type', 'application/json');
    }

    const responseBody = await upstreamRes.text();
    const safeBody = upstreamRes.status === 204 ? null : responseBody;
    return new NextResponse(safeBody, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  } catch (err: unknown) {
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return NextResponse.json(
      {
        error: isAbort
          ? 'El backend no respondió a tiempo.'
          : 'No se pudo contactar al backend.',
      },
      { status: isAbort ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}

