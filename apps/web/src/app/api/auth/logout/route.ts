import { NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { REFRESH_COOKIE_NAME } from '@/core/auth/session-cookie';
import { clearSessionCookies, readCookie } from '@/core/auth/sessionTokens';
import { publicRedirectUrl } from '@/core/auth/publicRedirect';
import { ADMIN_REFRESH_COOKIE } from '@/core/auth/session-cookie';
import { exitViewUpstream, isInView } from '@/core/auth/loginAs';
import { requestOrigin } from '@/core/auth/requestOrigin';

/**
 * Logout: revokes the refresh token family in the Rust API
 * (`POST /api/v1/auth/logout {refreshToken}`) and ALWAYS clears both cookies,
 * even when the backend call fails (the user must be able to leave).
 */

const LOGOUT_TIMEOUT_MS = 5_000;

async function revokeUpstream(req: Request): Promise<void> {
  // In a «Ver como» the view ends first, then the administrator's own session is revoked.
  const inView = isInView(req);
  if (inView) await exitViewUpstream(req);
  const refreshToken = readCookie(req, inView ? ADMIN_REFRESH_COOKIE : REFRESH_COOKIE_NAME);
  if (!refreshToken) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGOUT_TIMEOUT_MS);
  try {
    await backendFetch(req, '/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    console.error('Logout: backend revoke failed', error);
  } finally {
    clearTimeout(timer);
  }
}

const FORBIDDEN = 'Solicitud de cierre de sesión no permitida desde otro origen.';

/**
 * Cross-site requests must not end a session (logout CSRF): the cookies are
 * SameSite, but a cross-site response can still clear them. POST is refused
 * only on evidence of another origin (a non-browser client sends none); GET
 * needs positive same-origin evidence, see below.
 */
export async function POST(req: Request) {
  if (requestOrigin(req) === 'foreign') {
    return NextResponse.json({ error: FORBIDDEN }, { status: 403 });
  }
  await revokeUpstream(req);
  // The confirmation form below is a document navigation: land on /login.
  if (req.headers.get('sec-fetch-dest') === 'document') {
    const redirect = NextResponse.redirect(publicRedirectUrl(req, '/login'), 303);
    clearSessionCookies(redirect);
    return redirect;
  }
  const response = NextResponse.json({
    success: true,
    message: 'Sesión cerrada correctamente.',
  });
  clearSessionCookies(response);
  return response;
}

// Plain markup on purpose: a standalone page outside the app shell, with no
// styling that could need design tokens. `frame-ancestors 'none'` keeps the
// confirm button from being clickjacked.
const CONFIRM_HTML = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Cerrar sesión</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><main><h1>¿Cerrar sesión?</h1>
<p>Llegaste a esta página desde otro sitio. Tu sesión sigue abierta hasta que lo confirmes.</p>
<form method="post" action="/api/auth/logout"><button type="submit">Cerrar sesión</button></form>
<p><a href="/inicio">Volver a Vantegrate</a></p></main></body></html>`;

/**
 * GET variant: `(app)/layout.tsx` and the server-side auth guards redirect here
 * when the session is no longer usable (same-origin navigations, or `none` for
 * a typed URL); clearing the cookies is what breaks the redirect loop with the
 * middleware. A GET without same-origin evidence (a link or image on another
 * site) changes nothing: it answers a confirmation page whose POST form does
 * the logout.
 */
export async function GET(req: Request): Promise<NextResponse> {
  if (requestOrigin(req) !== 'same') {
    return new NextResponse(CONFIRM_HTML, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "frame-ancestors 'none'",
        'X-Frame-Options': 'DENY',
      },
    });
  }
  await revokeUpstream(req);
  const response = NextResponse.redirect(publicRedirectUrl(req, '/login'), 307);
  clearSessionCookies(response);
  return response;
}
