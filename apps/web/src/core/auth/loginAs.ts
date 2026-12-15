import { NextResponse } from 'next/server';
import { backendFetch, type HostSource } from '@/core/lib/backend/backendFetch';
import type { LoginAsResponse } from '@vantegrate/api-types';
import {
  ADMIN_REFRESH_COOKIE,
  ADMIN_SESSION_COOKIE,
  LOGIN_AS_COOKIE,
  REFRESH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  buildRefreshCookieOptions,
  buildSessionCookieOptions,
  refreshTtlSeconds,
} from './session-cookie';
import { clearSessionCookies, clearViewCookies, readCookie, sessionCookieHeader } from './sessionTokens';

/**
 * «Ver como» on the BFF (login-as S2, S5): cookie swap, restore and the view's own renewal.
 * The backend is the authority; this only moves cookies. A view never has a refresh cookie, so
 * nothing here (or in the normal refresh route) can mint a normal token for the viewed person.
 */

const VIEW_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USERS_PATH = '/setup/administracion/users';

export function isInView(source: Request | Headers): boolean {
  return !!readCookie(source, LOGIN_AS_COOKIE);
}

/** Where the administrator lands when the view ends: the viewed person in Setup › Usuarios. */
export function viewReturnPath(source: Request | Headers): string {
  const id = readCookie(source, LOGIN_AS_COOKIE);
  return id && UUID.test(id) ? `${USERS_PATH}?usuario=${encodeURIComponent(id)}` : USERS_PATH;
}

function setSession(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, { ...buildSessionCookieOptions(), maxAge: refreshTtlSeconds() });
}

/** Renewed view token: same cookie, nothing else changes. */
export function setViewToken(response: NextResponse, token: string): void {
  setSession(response, token);
}

export function beginViewCookies(
  response: NextResponse,
  s: { viewToken: string; adminSession: string; adminRefresh: string | undefined; targetId: string },
): void {
  const opts = { ...buildRefreshCookieOptions() };
  response.cookies.set(ADMIN_SESSION_COOKIE, s.adminSession, opts);
  if (s.adminRefresh) response.cookies.set(ADMIN_REFRESH_COOKIE, s.adminRefresh, opts);
  setSession(response, s.viewToken);
  response.cookies.set(REFRESH_COOKIE_NAME, '', { ...opts, maxAge: 0 });
  response.cookies.set(LOGIN_AS_COOKIE, s.targetId, opts);
}

/** Ends the view in the browser: the administrator's own cookies come back; without them, a full sign-out. */
export function endViewCookies(response: NextResponse, source: Request | Headers): void {
  const adminSession = readCookie(source, ADMIN_SESSION_COOKIE);
  if (!adminSession) {
    clearSessionCookies(response);
    return;
  }
  const adminRefresh = readCookie(source, ADMIN_REFRESH_COOKIE);
  setSession(response, adminSession);
  if (adminRefresh) {
    response.cookies.set(REFRESH_COOKIE_NAME, adminRefresh, buildRefreshCookieOptions());
  } else {
    response.cookies.set(REFRESH_COOKIE_NAME, '', { ...buildRefreshCookieOptions(), maxAge: 0 });
  }
  clearViewCookies(response);
}

export type ViewRenewal =
  | { kind: 'ok'; accessToken: string; expiresIn: number }
  /** 401/403: the view is over (closed, admin or user no longer eligible). */
  | { kind: 'ended' }
  | { kind: 'unavailable' };

async function viewCall(source: HostSource, path: string): Promise<Response | null> {
  const token = readCookie(source as Request | Headers, SESSION_COOKIE_NAME);
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIEW_TIMEOUT_MS);
  try {
    return await backendFetch(source, path, {
      method: 'POST',
      headers: { Cookie: sessionCookieHeader(token), Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** `POST /api/v1/auth/login-as/refresh` with the current view token. */
export async function renewView(req: Request): Promise<ViewRenewal> {
  if (!readCookie(req, SESSION_COOKIE_NAME)) return { kind: 'ended' };
  const res = await viewCall(req, '/api/v1/auth/login-as/refresh');
  if (!res) return { kind: 'unavailable' };
  if (res.status === 401 || res.status === 403) return { kind: 'ended' };
  if (!res.ok) return { kind: 'unavailable' };
  const body = (await res.json().catch(() => null)) as Partial<LoginAsResponse> | null;
  if (!body || typeof body.accessToken !== 'string' || !body.accessToken) return { kind: 'unavailable' };
  const expiresIn = typeof body.expiresIn === 'number' && body.expiresIn > 0 ? body.expiresIn : 900;
  return { kind: 'ok', accessToken: body.accessToken, expiresIn };
}

/** `POST /api/v1/auth/login-as/exit`; best effort: the administrator must always be able to leave. */
export async function exitViewUpstream(req: Request): Promise<void> {
  const res = await viewCall(req, '/api/v1/auth/login-as/exit');
  if (!res || (!res.ok && res.status !== 401 && res.status !== 403)) {
    console.error('Login-as: backend exit failed', res?.status);
  }
}

export const VIEW_MESSAGES = {
  ended: 'La vista terminó. Volviste a tu sesión.',
  unavailable: 'No se pudo renovar la vista.',
  notInView: 'No estás viendo como otra persona.',
} as const;
