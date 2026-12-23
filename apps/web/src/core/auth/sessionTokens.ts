import type { NextResponse } from 'next/server';
import type { LoginResponse, RefreshResponse } from '@vantegrate/api-types';
import { backendFetch, type HostSource } from '@/core/lib/backend/backendFetch';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  PASSWORD_CHANGE_COOKIE,
  ADMIN_SESSION_COOKIE,
  ADMIN_REFRESH_COOKIE,
  LOGIN_AS_COOKIE,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
  refreshTtlSeconds,
} from './session-cookie';

/**
 * Session tokens issued by the Rust API (`/api/v1/auth/*`), and the one place
 * the BFF rotates them.
 *
 * The session cookie holds the short-lived access token. It lives as long as
 * the refresh cookie on purpose: when the access token expires the backend
 * answers 401 and the BFF refreshes ONCE and retries, instead of the browser
 * silently dropping the cookie and every request failing as "unauthenticated".
 */

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

/** Short-lived marker set by the GET refresh redirect; breaks refresh loops. */
export const REFRESHED_MARKER_COOKIE = 'vantegrate_refreshed';

const REFRESH_TIMEOUT_MS = 5_000;
/** Concurrent requests carrying the same (about to be rotated) refresh token share one rotation. */
const ROTATION_SHARE_MS = 20_000;

export function readCookie(source: Request | Headers, name: string): string | undefined {
  const header = (source instanceof Headers ? source : source.headers).get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return undefined;
}

export function sessionCookieHeader(accessToken: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(accessToken)}`;
}

export function setSessionCookies(response: NextResponse, tokens: SessionTokens): void {
  response.cookies.set(SESSION_COOKIE_NAME, tokens.accessToken, {
    ...buildSessionCookieOptions(),
    maxAge: refreshTtlSeconds(),
  });
  response.cookies.set(REFRESH_COOKIE_NAME, tokens.refreshToken, buildRefreshCookieOptions());
}

/**
 * UX hint for the middleware (S29): the user still holds a temporary password, so every page
 * must go to the change page BEFORE rendering (a redirect inside a layout loops the client
 * router after login). Never an authority: the backend refuses the API itself.
 */
export function setPasswordChangeHint(response: NextResponse): void {
  response.cookies.set(PASSWORD_CHANGE_COOKIE, '1', {
    ...buildRefreshCookieOptions(),
  });
}

export function clearPasswordChangeHint(response: NextResponse): void {
  response.cookies.set(PASSWORD_CHANGE_COOKIE, '', { ...buildRefreshCookieOptions(), maxAge: 0 });
}

export function clearSessionCookies(response: NextResponse): void {
  clearPasswordChangeHint(response);
  response.cookies.set(SESSION_COOKIE_NAME, '', { ...buildSessionCookieOptions(), maxAge: 0 });
  response.cookies.set(REFRESH_COOKIE_NAME, '', { ...buildRefreshCookieOptions(), maxAge: 0 });
  // Any full sign-out also ends a «Ver como»: nothing of the stashed admin session survives.
  clearViewCookies(response);
}

/** Drops the «Ver como» marker and the stashed administrator pair (not the session cookies). */
export function clearViewCookies(response: NextResponse): void {
  for (const name of [ADMIN_SESSION_COOKIE, ADMIN_REFRESH_COOKIE, LOGIN_AS_COOKIE]) {
    response.cookies.set(name, '', { ...buildRefreshCookieOptions(), maxAge: 0 });
  }
}

/** Tokens out of a login/refresh body; null when the shape is unusable. */
export function tokensFromPayload(
  payload: Partial<LoginResponse & RefreshResponse> | null | undefined,
): SessionTokens | null {
  if (!payload || typeof payload !== 'object') return null;
  const accessToken = payload.accessToken ?? payload.token;
  const { refreshToken } = payload;
  if (typeof accessToken !== 'string' || !accessToken) return null;
  if (typeof refreshToken !== 'string' || !refreshToken) return null;
  const expiresIn =
    typeof payload.expiresIn === 'number' && payload.expiresIn > 0 ? payload.expiresIn : 900;
  return { accessToken, refreshToken, expiresIn };
}

export type RefreshOutcome =
  | { ok: true; tokens: SessionTokens }
  /** The backend refused the refresh token (401/403): the session is over. */
  | { ok: false; rejected: true }
  /** Network failure, 429, 5xx or an unusable body: the session may still be fine. */
  | { ok: false; rejected: false; status: number };

const recent = new Map<string, { at: number; outcome: Promise<RefreshOutcome> }>();

async function rotate(source: HostSource, refreshToken: string): Promise<RefreshOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  // The API names the device of the session from it (only login and refresh send it).
  const incoming = source instanceof Headers ? source : source?.headers;
  const agent = incoming?.get('user-agent');
  try {
    const res = await backendFetch(source, '/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(agent ? { 'User-Agent': agent } : {}) },
      body: JSON.stringify({ refreshToken }),
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) return { ok: false, rejected: true };
    if (!res.ok) return { ok: false, rejected: false, status: res.status };
    const tokens = tokensFromPayload((await res.json().catch(() => null)) as RefreshResponse | null);
    if (!tokens) return { ok: false, rejected: false, status: 502 };
    return { ok: true, tokens };
  } catch {
    return { ok: false, rejected: false, status: 502 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Rotates the refresh token. Refresh tokens are single use (S13: reuse revokes
 * the whole family), so parallel requests that carry the same cookie must not
 * each rotate it: they share the first rotation for a short window.
 */
export function refreshSession(source: HostSource, refreshToken: string): Promise<RefreshOutcome> {
  const now = Date.now();
  for (const [key, entry] of recent) {
    if (now - entry.at > ROTATION_SHARE_MS) recent.delete(key);
  }
  const shared = recent.get(refreshToken);
  if (shared) return shared.outcome;
  const outcome = rotate(source, refreshToken);
  recent.set(refreshToken, { at: now, outcome });
  void outcome.then((o) => {
    if (!o.ok) recent.delete(refreshToken);
  });
  return outcome;
}

/** Only same-site relative paths survive; anything else becomes /inicio. */
export function safeNextPath(raw: string | null | undefined): string {
  // Control characters are rejected outright: URL parsing strips tab, LF and CR, so `/\t/evil`
  // would become the protocol-relative `//evil` once resolved.
  // eslint-disable-next-line no-control-regex
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) {
    return '/inicio';
  }
  // Defence in depth: the resolved URL must stay on the same origin.
  const base = 'http://same-origin.invalid';
  const resolved = new URL(raw, base);
  if (resolved.origin !== base) return '/inicio';
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function refreshRedirectPath(next: string): string {
  return `/api/auth/refresh?next=${encodeURIComponent(safeNextPath(next))}`;
}
