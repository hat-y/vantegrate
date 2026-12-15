import { NextResponse } from 'next/server';
import { REFRESH_COOKIE_NAME } from '@/core/auth/session-cookie';
import {
  VIEW_MESSAGES,
  endViewCookies,
  isInView,
  renewView,
  setViewToken,
  viewReturnPath,
} from '@/core/auth/loginAs';
import { publicRedirectUrl } from '@/core/auth/publicRedirect';
import {
  REFRESHED_MARKER_COOKIE,
  clearSessionCookies,
  readCookie,
  refreshSession,
  safeNextPath,
  setSessionCookies,
} from '@/core/auth/sessionTokens';

/**
 * Rotates the session through `POST /api/v1/auth/refresh`.
 *
 * - POST (JSON): used by fetchers; 200 `{success, expiresIn}` with both
 *   cookies rotated, 401 + cookies cleared when the backend refuses the token,
 *   502 when the backend is unreachable (cookies kept: the session may be fine).
 * - GET `?next=/path`: used by pages after the backend rejected the session
 *   cookie (server components cannot set cookies). Redirects to `next` (a
 *   same-site path only) or to /login with the cookies cleared.
 */

export const dynamic = 'force-dynamic';

const MESSAGES = {
  none: 'No hay sesión para renovar.',
  expired: 'Sesión expirada. Vuelve a iniciar sesión.',
  unavailable: 'No se pudo refrescar la sesión.',
} as const;

/**
 * During a «Ver como» this route never rotates a normal session (that would mint a token for the
 * viewed person): it renews the VIEW instead, or ends it when the backend refuses.
 */
async function renewDuringView(req: Request, onOk: (token: string, expiresIn: number) => NextResponse, onEnded: () => NextResponse) {
  const outcome = await renewView(req);
  if (outcome.kind === 'unavailable') {
    return NextResponse.json({ error: VIEW_MESSAGES.unavailable }, { status: 502 });
  }
  if (outcome.kind === 'ended') {
    const response = onEnded();
    endViewCookies(response, req);
    return response;
  }
  const response = onOk(outcome.accessToken, outcome.expiresIn);
  setViewToken(response, outcome.accessToken);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function POST(req: Request): Promise<NextResponse> {
  if (isInView(req)) {
    return renewDuringView(
      req,
      (_t, expiresIn) => NextResponse.json({ success: true, expiresIn }),
      () => NextResponse.json({ error: VIEW_MESSAGES.ended, ended: true, redirectTo: viewReturnPath(req) }, { status: 401 }),
    );
  }
  const refreshValue = readCookie(req, REFRESH_COOKIE_NAME);
  if (!refreshValue) return NextResponse.json({ error: MESSAGES.none }, { status: 401 });

  const outcome = await refreshSession(req, refreshValue);
  if (!outcome.ok && outcome.rejected) {
    const response = NextResponse.json({ error: MESSAGES.expired }, { status: 401 });
    clearSessionCookies(response);
    return response;
  }
  if (!outcome.ok) {
    return NextResponse.json({ error: MESSAGES.unavailable }, { status: 502 });
  }
  const response = NextResponse.json({ success: true, expiresIn: outcome.tokens.expiresIn });
  setSessionCookies(response, outcome.tokens);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function GET(req: Request): Promise<NextResponse> {
  const url = new URL(req.url);
  const next = safeNextPath(url.searchParams.get('next'));
  if (isInView(req)) {
    return renewDuringView(
      req,
      () => NextResponse.redirect(publicRedirectUrl(req, next), 307),
      () => NextResponse.redirect(publicRedirectUrl(req, viewReturnPath(req)), 307),
    );
  }
  const refreshValue = readCookie(req, REFRESH_COOKIE_NAME);

  const toLogin = () => {
    const response = NextResponse.redirect(publicRedirectUrl(req, '/login'), 307);
    clearSessionCookies(response);
    return response;
  };
  if (!refreshValue) return toLogin();

  const outcome = await refreshSession(req, refreshValue);
  if (!outcome.ok) {
    if (outcome.rejected) return toLogin();
    return NextResponse.json({ error: MESSAGES.unavailable }, { status: 502 });
  }
  const response = NextResponse.redirect(publicRedirectUrl(req, next), 307);
  setSessionCookies(response, outcome.tokens);
  // Loop guard: a rejected session right after this redirect means logout.
  response.cookies.set(REFRESHED_MARKER_COOKIE, '1', {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    maxAge: 15,
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
