import { NextRequest, NextResponse } from 'next/server';
import { signToken } from '@/core/auth/jwt';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
  sessionTtlSeconds,
} from '@/core/auth/session-cookie';


/**
 * Stage 7B-1 — auth/login BFF.
 *
 * - Calls bravik-back POST /api/auth/login.
 * - Accepts the Bravik token-only response shape (legacy): `{ token }`.
 * - Also accepts the Stage 7B-2 shape with split sessions:
 *     `{ token, accessToken, refreshToken, expiresIn }`
 *   The back ships both `accessToken`/`refreshToken` for forward-compat;
 *   we normalize them through the legacy `token` field as a defensive
 *   fallback so an older back still works.
 * - Optionally fetches /api/auth/me to fill in display name / role when
 *   Bravik only returns a token. Falls back gracefully on failure.
 * - Sets BOTH `vantegrate_session` (HttpOnly, 15 min) AND `vantegrate_refresh`
 *   (HttpOnly, 7 days env-controlled) cookies server-side.
 * - Returns a normalized `{ success, user, expiresIn }` payload so the browser
 *   no longer needs to write the cookie client-side.
 *
 * Env:
 *   - BACK_URL: canonical base URL of bravik-back (preferred). Mirrors the
 *     consolidated env name used by `src/custom/lib/backServerFetch.ts`.
 *     Default: http://localhost:3001 (the canonical local bravik-back port).
 *   - BRAVIK_BACK_URL: legacy alias still accepted during cutover; ignored
 *     when BACK_URL is set.
 *   - CHAT_BACKEND_URL: legacy alias still accepted during cutover; ignored
 *     when BACK_URL or BRAVIK_BACK_URL is set. Will be removed in a later
 *     Stage 7B slice.
 *   - JWT_SECRET must match the back; the cookie is signed by the same
 *     secret via `verifyToken` consumers, so this is a load-bearing
 *     invariant (see src/core/auth/jwt.ts).
 *   - SESSION_TTL_SECONDS / REFRESH_TTL_SECONDS override the cookie maxAge.
 *
 * Precedence: BACK_URL > BRAVIK_BACK_URL > CHAT_BACKEND_URL > default(3001).
 */

interface BravikLoginResponse {
  token: string;
  /** Stage 7B-2: short-lived access token (15 min). Equal to `token` today. */
  accessToken?: string;
  /** Stage 7B-2: long-lived refresh token (env JWT_REFRESH_TTL). */
  refreshToken?: string;
  /** Stage 7B-2: upstream-declared expiry in seconds. Echoed back verbatim. */
  expiresIn?: number;
  user?: {
    username?: string;
    role?: 'admin' | 'user';
    displayName?: string;
  };
  /** Stage 7B-1: legacy field. Some responses returned a string instead. */
  expiresInLegacy?: string;
}

interface BravikAuthMeResponse {
  user?: {
    username: string;
    role: 'admin' | 'user';
    displayName: string;
  };
}

interface NormalizedLoginResult {
  accessToken: string;
  refreshToken: string;
  user: {
    username: string;
    role: 'admin' | 'user';
    displayName: string;
  };
  expiresIn: number;
}

function resolveBravikBaseUrl(): string {
  const canonical = process.env.BACK_URL;
  if (canonical && canonical.length > 0) return canonical.replace(/\/+$/, '');
  const legacy = process.env.BRAVIK_BACK_URL;
  if (legacy && legacy.length > 0) return legacy.replace(/\/+$/, '');
  const deprecated = process.env.CHAT_BACKEND_URL;
  if (deprecated && deprecated.length > 0) return deprecated.replace(/\/+$/, '');
  return 'http://localhost:3001';
}

async function fetchAuthMe(baseUrl: string, token: string): Promise<NormalizedLoginResult['user'] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const body = (await res.json()) as BravikAuthMeResponse;
    if (!body.user) return null;
    return {
      username: body.user.username,
      role: body.user.role,
      displayName: body.user.displayName,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalize(data: BravikLoginResponse, fetchedUser: NormalizedLoginResult['user'] | null): NormalizedLoginResult {
  const user = {
    username: data.user?.username ?? fetchedUser?.username ?? '',
    role: data.user?.role ?? fetchedUser?.role ?? 'user',
    displayName:
      data.user?.displayName ??
      fetchedUser?.displayName ??
      data.user?.username ??
      fetchedUser?.username ??
      '',
  };
  // Stage 7B-2: prefer the new explicit fields, fall back to the legacy
  // `token` field so older backends still work. The session cookie value
  // must be verifiable by `verifyToken` (defense in depth below).
  const accessToken = data.accessToken ?? data.token;
  const refreshToken = data.refreshToken ?? data.token;
  const expiresInSeconds =
    typeof data.expiresIn === 'number' && data.expiresIn > 0
      ? data.expiresIn
      : sessionTtlSeconds();
  return {
    accessToken,
    refreshToken,
    user,
    expiresIn: expiresInSeconds,
  };
}

export async function POST(req: NextRequest) {
  let body: { username?: string; password?: string };
  try {
    body = (await req.json()) as { username?: string; password?: string };
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo de la petición inválido.' },
      { status: 400 },
    );
  }

  const username = body.username?.trim();
  const password = body.password;
  if (!username || !password) {
    return NextResponse.json(
      { error: 'Por favor, introduce usuario y contraseña.' },
      { status: 400 },
    );
  }

  const baseUrl = resolveBravikBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    clearTimeout(timer);
    const message =
      (error as { name?: string })?.name === 'AbortError'
        ? 'El servicio de autenticación no responde. ¿Está corriendo el back?'
        : 'Ocurrió un error en el servidor.';
    return NextResponse.json({ error: message }, { status: 502 });
  }
  clearTimeout(timer);

  if (upstream.status === 401 || upstream.status === 403) {
    return NextResponse.json(
      { error: 'Usuario o contraseña incorrectos.' },
      { status: 401 },
    );
  }
  if (!upstream.ok) {
    let detail = '';
    try {
      const peek = (await upstream.text()) ?? '';
      detail = peek.slice(0, 200);
    } catch {
      // Ignore body read errors; surface generic message instead.
    }
    return NextResponse.json(
      {
        error: 'Error de autenticación.',
        ...(detail ? { detail } : {}),
      },
      { status: upstream.status },
    );
  }

  let payload: BravikLoginResponse;
  try {
    payload = (await upstream.json()) as BravikLoginResponse;
  } catch {
    return NextResponse.json(
      { error: 'Respuesta inválida del servicio de autenticación.' },
      { status: 502 },
    );
  }

  if (!payload?.token || typeof payload.token !== 'string') {
    return NextResponse.json(
      { error: 'Respuesta inválida del servicio de autenticación.' },
      { status: 502 },
    );
  }

  // Sanity-check that the JWT is signable with the shared secret; if not,
  // we refuse to set the cookie because no consumer will be able to verify it.
  // The defense applies to the access token (the value we put in the
  // vantegrate_session cookie). If the access token fails verification but
  // the refresh token is present, we still fail closed — the BFF only
  // continues when the session cookie value will be consumable.
  const { verifyToken } = await import('@/core/auth/jwt');
  const sessionCookieValue = payload.accessToken ?? payload.token;
  const verified = verifyToken(sessionCookieValue);
  if (!verified) {
    return NextResponse.json(
      { error: 'Token firmado con un secreto no compartido con el front.' },
      { status: 502 },
    );
  }

  // Optional /me lookup only when login did not include user details.
  const fetchedUser =
    payload.user?.username && payload.user?.role
      ? null
      : await fetchAuthMe(baseUrl, payload.token);

  const normalized = normalize(payload, fetchedUser);

  const response = NextResponse.json({
    success: true,
    user: normalized.user,
    expiresIn: normalized.expiresIn,
  });

  // Set both cookies server-side. The refresh cookie carries the long-lived
  // refresh token; the session cookie carries the short-lived access token
  // (or the legacy `token` field) that all BFF routes forward upstream.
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
  return response;
}

// `signToken` is still exported for backward compatibility.
    // After `remove-oracle-stub` retired `/api/dev/session`, no internal
    // route in this repo calls it. `verifyToken` (in src/core/auth/jwt.ts)
    // is the load-bearing consumer that gates every protected route.
export { signToken };


