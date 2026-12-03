import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import {
  SESSION_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  buildSessionCookieOptions,
  buildRefreshCookieOptions,
} from '@/core/auth/session-cookie';


/**
 * Write an expired cookie matching the same attributes used at issue time,
 * so deletion is correct even when those attributes are stricter than the
 * browser defaults. Both the session cookie and the refresh cookie must be
 * cleared explicitly — the refresh cookie is HttpOnly so the browser cannot
 * clear it from JS, and a stale refresh cookie would survive the delete.
 *
 * NOTE: this BFF does not propagate the logout to the upstream
 * bravik-back `/api/auth/logout` endpoint in this PR. The upstream
 * revokes the access JWT (and would rotate the refresh token) — that
 * requires a server-to-server call that we are deferring to a follow-up
 * PR. The browser-side cookie clear is sufficient to break the redirect
 * loop described in the GET-redirect variant below.
 */
async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, '', {
    ...buildSessionCookieOptions(),
    maxAge: 0,
  });
  cookieStore.set(REFRESH_COOKIE_NAME, '', {
    ...buildRefreshCookieOptions(),
    maxAge: 0,
  });
}

export async function POST() {
  try {
    await clearSessionCookie();
    return NextResponse.json({ success: true, message: 'Sesión cerrada correctamente.' });
  } catch (error: unknown) {
    console.error('Logout error:', error);
    return NextResponse.json(
      { error: 'Error al procesar el cierre de sesión.' },
      { status: 500 },
    );
  }
}

/**
 * GET variant: used by `(app)/layout.tsx` when `verifyToken()` returns null
 * (stale / invalid / expired JWT). The layout calls
 * `redirect('/api/auth/logout')` which the browser follows as a 307 GET.
 * Clearing the cookie here is what breaks the loop — without it the
 * middleware would still see a stale cookie on the next request and bounce
 * the user back to the home URL.
 */
export async function GET(req: Request): Promise<NextResponse> {
  try {
    await clearSessionCookie();
  } catch (error: unknown) {
    console.error('Logout (GET) error:', error);
    // Fall through: still redirect to /login so the user lands on a usable
    // page even if cookie-clearing fails (e.g., headers already sent).
  }
  return NextResponse.redirect(new URL('/login', req.url), 307);
}


