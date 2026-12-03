import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { verifyToken } from '@/core/auth/jwt';

/**
 * Resolves the inbound request's session cookie and returns:
 *   - `ok: true` with the raw `Cookie:` header value (so the caller can
 *     forward it verbatim to the upstream — Stage 7B-2 transport)
 *   - `ok: false` with a 401 `NextResponse` when the session is missing
 *     or invalid.
 *
 * The previous contract returned `{ ok: true, token }` so callers could
 * build `Authorization: Bearer ${token}`. The new contract returns the raw
 * `Cookie:` header value so callers can forward it without re-encoding
 * the JWT (HttpOnly cookies that contain dots and base64 chars hit URL
 * parsers when re-built from a single token). The session cookie is the
 * only authentication signal the BFF routes forward — the refresh cookie
 * is only consumed by `POST /api/auth/refresh`.
 *
 * Defense in depth: we still verify the JWT locally with the shared
 * secret. The session cookie value is the only thing we look at, so
 * crafting a valid Cookie header to a BFF route is the same as crafting
 * a valid Authorization Bearer header to the legacy route — both are
 * pinned to the same JWT_SECRET.
 */
export async function authorizeCoreRequest(): Promise<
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
  // The session cookie is the only thing we forward. Re-serialize a
  // minimal `Cookie:` header so the upstream sees exactly what the
  // browser sent (with the token verified locally above).
  const cookieHeader = serializeCookieHeader([
    { name: 'vantegrate_session', value: sessionToken },
  ]);
  return { ok: true, cookieHeader };
}

/**
 * Serialize a list of `{name, value}` cookie entries as a single
 * `Cookie:` header value. Mirrors the URL-encoding rules from the
 * `cookie` npm package (RFC 6265 §5.2): single space separator, no
 * encoding for ASCII tokens, percent-encode everything else.
 */
function serializeCookieHeader(
  cookies: Array<{ name: string; value: string }>,
): string {
  return cookies
    .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
}

