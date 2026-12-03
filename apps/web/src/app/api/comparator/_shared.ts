/**
 * Shared auth helper for `/api/comparator/*` route handlers.
 *
 * Mirrors the pattern used in `src/app/api/chat/*` handlers:
 *   1. Read the `vantegrate_session` cookie via `cookies()`.
 *   2. Verify it locally with the same JWT secret the back uses
 *      (`@/core/auth/jwt`).
 *   3. Return a 401 NextResponse if either step fails.
 *
 * Stage 7B-2 transport: the `ok: true` branch carries the raw `Cookie:`
 * header value the caller forwards verbatim to the upstream. The upstream
 * `comparator` routes now read the session cookie off the inbound
 * `Cookie:` header instead of constructing an `Authorization: Bearer`
 * header from the token. The refresh cookie is NOT forwarded — it is
 * consumed only by `/api/auth/refresh`.
 *
 * Centralizing the gate here keeps the route handler thin and avoids two
 * cookie reads per request.
 */

import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { verifyToken } from '@/core/auth/jwt';

export async function authorizeComparatorRequest(): Promise<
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
  return {
    ok: true,
    cookieHeader: `vantegrate_session=${sessionToken}`,
  };
}

