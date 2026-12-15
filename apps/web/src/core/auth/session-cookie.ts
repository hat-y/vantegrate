
export const SESSION_COOKIE_NAME = 'vantegrate_session';

/**
 * Refresh cookie name.
 *
 * Stage 7B-2 (cookie-session-auth, option A) pairs the short-lived session
 * cookie above with a long-lived refresh cookie. The bravik-back Stage 7B-2
 * PR #57 now emits both `vantegrate_session` (15 min) and `vantegrate_refresh`
 * (env `JWT_REFRESH_TTL`) on login + refresh responses, and rotates the
 * refresh value on every successful refresh. The BFF mirrors those names
 * exactly so the `Set-Cookie` we issue here matches the shape the backend
 * expects to see on subsequent requests.
 */
export const REFRESH_COOKIE_NAME = 'vantegrate_refresh';

/** Hint cookie of the temporary-password gate (S29), read by the middleware; see sessionTokens. */
export const PASSWORD_CHANGE_COOKIE = 'vantegrate_pwchange';

/**
 * «Ver como» (login-as S5). While an administrator views as someone else, `vantegrate_session`
 * holds the VIEW token (there is no refresh cookie), the administrator's own pair is stashed in
 * the two `admin` cookies and `vantegrate_login_as` (value: the viewed user's id) marks the view.
 * All httpOnly; the browser learns about the view only from `/me` (`actingAs`).
 */
export const ADMIN_SESSION_COOKIE = 'vantegrate_admin_session';
export const ADMIN_REFRESH_COOKIE = 'vantegrate_admin_refresh';
export const LOGIN_AS_COOKIE = 'vantegrate_login_as';

export function isProductionNodeEnv(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function sessionTtlSeconds(): number {
  const raw = process.env.SESSION_TTL_SECONDS;
  if (raw) {
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 60 * 60; // 1 hour default
}

/**
 * Refresh cookie TTL in seconds.
 *
 * Default: 7 days. Rationale: matches the typical "stay signed in for a week"
 * expectation we expose in the UI (the session cookie is the short-lived
 * signal that drives the header avatar; the refresh cookie is the
 * long-lived fallback that lets the BFF mint a new session after the
 * header one expires). The bravik-back default (`JWT_REFRESH_TTL`) is the
 * same shape, but the BFF re-issues the `Set-Cookie` with its own TTL so
 * the browser-side cookie state stays consistent with the upstream
 * rotation policy.
 *
 * Override: set `REFRESH_TTL_SECONDS` in the environment. Any non-numeric
 * or non-positive value falls back to the 7-day default — mirrors the
 * lenient validation in `sessionTtlSeconds()`.
 */
export function refreshTtlSeconds(): number {
  const raw = process.env.REFRESH_TTL_SECONDS;
  if (raw) {
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 7 * 24 * 60 * 60; // 7 days default
}

export function buildSessionCookieOptions(): {
  httpOnly: true;
  path: string;
  sameSite: 'lax';
  secure: boolean;
  maxAge: number;
} {
  return {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: isProductionNodeEnv(),
    maxAge: sessionTtlSeconds(),
  };
}

/**
 * Refresh cookie has the same shape as the session cookie (HttpOnly,
 * Path=/, SameSite=Lax, Secure in production) but a longer `maxAge` so it
 * survives the short session cookie expiry. The BFF reads this cookie only
 * from POST /api/auth/refresh — it is never forwarded to upstream in
 * non-refresh routes (those routes forward the session cookie via the
 * raw `Cookie:` header instead).
 */
export function buildRefreshCookieOptions(): {
  httpOnly: true;
  path: string;
  sameSite: 'lax';
  secure: boolean;
  maxAge: number;
} {
  return {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: isProductionNodeEnv(),
    maxAge: refreshTtlSeconds(),
  };
}


