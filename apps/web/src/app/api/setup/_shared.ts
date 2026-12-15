import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { resolveBackBaseUrl } from '@/core/lib/backBaseUrl';
import { canManageSetup, fetchMe } from '@/core/auth/me';
import { proxyToBackend } from '@/core/lib/backend/proxy';

/**
 * Shared auth + upstream helpers for Setup → Permisos BFF routes.
 * Session check first (401 without a valid session cookie, no upstream call).
 * Then defense in depth, fail-closed (S23): `/me` (Rust, request-cached) must
 * grant `setup:manage`. 401 no/rejected session, 503 `/me` unavailable or
 * malformed, 403 without the permission; all before any upstream call. Rust
 * still enforces `setup:manage` itself. The Rust JWT carries no admin/user
 * role claim, so a local role check would deny everyone.
 *
 * Stage 7B-2: returns the raw `Cookie:` header so callers can forward it
 * verbatim to the upstream. The legacy `{ ok: true, token }` contract is
 * gone — the refresh cookie is consumed only by `/api/auth/refresh`, not
 * by these setup routes.
 */

const SESSION_EXPIRED = 'Tu sesión venció. Iniciá sesión de nuevo.';

export async function authorizeSetupAdmin(): Promise<
  { ok: true; cookieHeader: string } | { ok: false; response: NextResponse }
> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) {
    return {
      ok: false,
      response: NextResponse.json({ error: SESSION_EXPIRED }, { status: 401 }),
    };
  }
  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    return {
      ok: false,
      response: NextResponse.json({ error: SESSION_EXPIRED }, { status: 401 }),
    };
  }
  const me = await fetchMe();
  if (me.kind === 'no-session' || me.kind === 'rejected') {
    return {
      ok: false,
      response: NextResponse.json({ error: SESSION_EXPIRED }, { status: 401 }),
    };
  }
  if (me.kind === 'error') {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No se pudo verificar tu sesión. Intentá de nuevo.' }, { status: 503 }),
    };
  }
  if (!canManageSetup(me)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tenés permiso para administrar la configuración.' },
        { status: 403 },
      ),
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
  /** Query string including `?` (filters of a list); empty when omitted. */
  search?: string;
  /** Relay a non-JSON success body (a text export) with the upstream `Content-Type`. */
  binary?: boolean;
}): Promise<NextResponse> {
  // Public Host comes from the ambient Next request (see backendFetch).
  return proxyToBackend({
    source: null,
    path: opts.path,
    method: opts.method,
    bodyText: opts.bodyText ?? '',
    search: opts.search ?? '',
    binary: opts.binary,
    cookieHeader: opts.cookieHeader,
    timeoutMs: 60_000,
    messages: {
      timeout: 'El servidor no respondió a tiempo. Intentá de nuevo.',
      unreachable: 'No se pudo contactar el servidor. Intentá de nuevo.',
    },
  });
}
