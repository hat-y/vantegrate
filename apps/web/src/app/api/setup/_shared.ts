import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { hasAdminClaims, verifyToken } from '@/core/auth/jwt';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { proxyToBackend } from '@/core/lib/backend/proxy';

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

export const upstreamBaseUrl = resolveBackBaseUrl;

export function proxyToBack(opts: {
  cookieHeader: string;
  path: string;
  method: string;
  bodyText?: string;
}): Promise<NextResponse> {
  // Public Host comes from the ambient Next request (see backendFetch).
  return proxyToBackend({
    source: null,
    path: opts.path,
    method: opts.method,
    bodyText: opts.bodyText ?? '',
    search: '',
    cookieHeader: opts.cookieHeader,
    timeoutMs: 60_000,
    messages: {
      timeout: 'El backend no respondió a tiempo.',
      unreachable: 'No se pudo contactar al backend.',
    },
  });
}
