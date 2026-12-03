import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
  sessionTtlSeconds,
} from '@/core/auth/session-cookie';

/**
 * BFF — POST /api/auth/refresh.
 *
 * Stage 7B-2 (cookie-session-auth, option A): the barrel uses the long-lived
 * `vantegrate_refresh` cookie to mint a fresh `vantegrate_session` cookie
 * after the session one expires. The bravik-back upstream (`POST
 * /api/auth/refresh`) accepts the refresh token either as a `Cookie:
 * vantegrate_refresh=<value>` header or as a `body.refreshToken` and
 * responds with the rotated access + refresh tokens + an optional
 * `expiresIn`. This BFF forwards the cookie header verbatim (raw) and
 * mirrors the upstream response onto the response cookies.
 *
 * Why forward the raw `Cookie:` header instead of constructing one:
 *   - The back issues `Set-Cookie: vantegrate_refresh=...; HttpOnly; ...`
 *     on rotate and reads the value off the `Cookie:` header on the next
 *     request. Re-constructing the header risks dropping or re-encoding
 *     a value that includes characters the URL parser would touch; using
 *     the raw header preserves the bytes exactly.
 *   - The sign / verify lives entirely on the back; the BFF only relays.
 *
 * Failure modes:
 *   - No refresh cookie → 401 (mirrors upstream `401 { error: '...' }`).
 *   - Upstream 401/403 → clear both cookies locally, return 401.
 *   - Other upstream failure (timeout, 5xx, malformed body) → 502.
 *   - Successful rotation → mirror both cookies, return 200 with
 *     `{ success: true, expiresIn }`.
 *
 * NOTE: this route does NOT verify the upstream access token locally — the
 * session cookie value is the upstream-rotated JWT, and trusting the
 * upstream rotation is the Stage 7B-2 invariant. Defense in depth on the
 * access token is owned by the read-side BFF routes via
 * `authorizeCoreRequest` etc.
 */

const REFRESH_TIMEOUT_MS = 5_000;

function resolveBravikBaseUrl(): string {
  // Same precedence as the login BFF (BACK_URL > BRAVIK_BACK_URL >
  // CHAT_BACKEND_URL > default :3001). Duplicated here intentionally so the
  // refresh route does not introduce a circular dependency on the login
  // module's internal helper. If the precedence ever changes, update both
  // call sites consistently.
  const canonical = process.env.BACK_URL;
  if (canonical && canonical.length > 0) return canonical.replace(/\/+$/, '');
  const legacy = process.env.BRAVIK_BACK_URL;
  if (legacy && legacy.length > 0) return legacy.replace(/\/+$/, '');
  const deprecated = process.env.CHAT_BACKEND_URL;
  if (deprecated && deprecated.length > 0) return deprecated.replace(/\/+$/, '');
  return 'http://localhost:3001';
}

interface BravikRefreshResponse {
  token?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
}

function normalizeRefreshPayload(
  payload: BravikRefreshResponse,
): { accessToken: string; refreshToken: string; expiresIn: number } {
  const accessToken = payload.accessToken ?? payload.token ?? '';
  const refreshToken = payload.refreshToken ?? payload.token ?? '';
  const expiresIn =
    typeof payload.expiresIn === 'number' && payload.expiresIn > 0
      ? payload.expiresIn
      : sessionTtlSeconds();
  return { accessToken, refreshToken, expiresIn };
}

export async function POST(_req: Request): Promise<NextResponse> {
  const cookieStore = await cookies();
  const refreshValue = cookieStore.get(REFRESH_COOKIE_NAME)?.value;
  if (!refreshValue) {
    return NextResponse.json(
      { error: 'No refresh token.' },
      { status: 401 },
    );
  }

  const baseUrl = resolveBravikBaseUrl();
  const upstreamUrl = `${baseUrl}/api/auth/refresh`;
  const rawCookieHeader = `${REFRESH_COOKIE_NAME}=${refreshValue}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: rawCookieHeader,
      },
      // Send the cookie both in the header (preferred) and in the body so
      // older backends that only read `body.refreshToken` still work.
      body: JSON.stringify({ refreshToken: refreshValue }),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    clearTimeout(timer);
    const isAbort =
      (error as { name?: string })?.name === 'AbortError' ||
      (error as { name?: string })?.name === 'TimeoutError';
    return NextResponse.json(
      {
        error: isAbort
          ? 'El servicio de autenticación no responde. ¿Está corriendo el back?'
          : 'No se pudo contactar el servicio de autenticación.',
      },
      { status: isAbort ? 504 : 502 },
    );
  }
  clearTimeout(timer);

  if (upstream.status === 401 || upstream.status === 403) {
    // Upstream rejected the refresh token. Clear both cookies locally so
    // the browser stops sending a stale refresh value on subsequent
    // requests — the barrel is now unauthenticated.
    const response = NextResponse.json(
      { error: 'Sesión expirada. Vuelve a iniciar sesión.' },
      { status: 401 },
    );
    response.cookies.set(SESSION_COOKIE_NAME, '', {
      ...buildSessionCookieOptions(),
      maxAge: 0,
    });
    response.cookies.set(REFRESH_COOKIE_NAME, '', {
      ...buildRefreshCookieOptions(),
      maxAge: 0,
    });
    return response;
  }

  if (!upstream.ok) {
    let detail = '';
    try {
      const peek = (await upstream.text()) ?? '';
      detail = peek.slice(0, 200);
    } catch {
      // Body read failure is non-fatal; surface a generic message.
    }
    return NextResponse.json(
      {
        error: 'No se pudo refrescar la sesión.',
        ...(detail ? { detail } : {}),
      },
      { status: upstream.status >= 500 ? 502 : upstream.status },
    );
  }

  let payload: BravikRefreshResponse;
  try {
    payload = (await upstream.json()) as BravikRefreshResponse;
  } catch {
    return NextResponse.json(
      { error: 'Respuesta inválida del servicio de autenticación.' },
      { status: 502 },
    );
  }

  const normalized = normalizeRefreshPayload(payload);
  if (!normalized.accessToken || !normalized.refreshToken) {
    return NextResponse.json(
      { error: 'Respuesta inválida del servicio de autenticación.' },
      { status: 502 },
    );
  }

  const response = NextResponse.json({
    success: true,
    expiresIn: normalized.expiresIn,
  });
  response.cookies.set(
    SESSION_COOKIE_NAME,
    normalized.accessToken,
    buildSessionCookieOptions(),
  );
  response.cookies.set(
    REFRESH_COOKIE_NAME,
    normalized.refreshToken,
    buildRefreshCookieOptions(),
  );
  // Prevent intermediaries from caching the rotated tokens.
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

