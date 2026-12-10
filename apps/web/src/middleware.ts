import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { passwordChangeRedirect } from '@/core/auth/passwordGate';
import { PASSWORD_CHANGE_COOKIE } from '@/core/auth/session-cookie';

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const sessionToken = req.cookies.get('vantegrate_session')?.value;

  // ---------------------------------------------------------------------------
  // Legacy URL migration (sellium-product-setup, PR-3 + runtime fix).
  // The canonical URL for the *inbox list* is /sellium/chat-console.
  // /chat/inbox (the legacy inbox URL) redirects 308 to it.
  // /chat/inbox/<id> redirects to /sellium/chat-console/<id> so the
  // shared layout can keep the sidebar mounted across opens.
  // ---------------------------------------------------------------------------
  if (pathname === '/chat/inbox') {
    const url = req.nextUrl.clone();
    url.pathname = '/sellium/chat-console';
    return NextResponse.redirect(url, 308);
  }

  const legacyThread = pathname.match(/^\/chat\/inbox\/([^/]+)$/);
  if (legacyThread) {
    const url = req.nextUrl.clone();
    url.pathname = `/sellium/chat-console/${legacyThread[1]}`;
    return NextResponse.redirect(url, 308);
  }

  // Define public paths
  const isPublicPath =
    pathname === '/login' ||
    pathname === '/health' ||                 // deploy smoke (see deploy.sh on the VM)
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/health') ||     // Docker HEALTHCHECK inside the container
    pathname.startsWith('/chat/') ||          // kept during migration window
    pathname.startsWith('/sellium/') ||       // Sellium routes (dev bypass)
    pathname.startsWith('/api/core/');         // BFF proxy to the backend

  // Define asset paths to ignore
  const isAsset =
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon.ico') ||
    pathname.includes('.');

  if (isAsset) {
    return NextResponse.next();
  }

  // The access cookie is gone but the refresh cookie is not: rotate the
  // session in the route handler (the only place cookies can be rewritten)
  // and come back. A refused refresh clears the cookies and lands on /login.
  const refreshToken = req.cookies.get('vantegrate_refresh')?.value;
  if (!sessionToken && refreshToken && !pathname.startsWith('/api/') && pathname !== '/login') {
    const url = req.nextUrl.clone();
    url.pathname = '/api/auth/refresh';
    url.search = `?next=${encodeURIComponent(`${pathname}${req.nextUrl.search}`)}`;
    return NextResponse.redirect(url);
  }

  // If no session token is present and trying to access private path, redirect to login
  if (!sessionToken && !isPublicPath) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // A temporary password (S29): pages go to the change page here, as a plain redirect, so no
  // layout has to redirect during a client navigation. Hint cookie set by login; the (app)
  // layout and the backend gate stay the real enforcement.
  if (sessionToken && req.cookies.get(PASSWORD_CHANGE_COOKIE)?.value === '1' && !pathname.startsWith('/api/')) {
    const target = passwordChangeRedirect(true, pathname);
    if (target) {
      const url = req.nextUrl.clone();
      url.pathname = target;
      url.search = '';
      return NextResponse.redirect(url);
    }
  }

  // Logged-in users go to the landing route (/inicio), which picks the app: last used, group
  // default, first visible, or "sin aplicaciones". Never a hard-coded app.
  if (sessionToken && pathname === '/login') {
    const url = req.nextUrl.clone();
    url.pathname = '/inicio';
    return NextResponse.redirect(url);
  }

  if (pathname === '/') {
    const url = req.nextUrl.clone();
    url.pathname = '/inicio';
    return NextResponse.redirect(url);
  }

  // Server components read the requested path to come back after a refresh.
  const forwarded = new Headers(req.headers);
  forwarded.set('x-vantegrate-path', `${pathname}${req.nextUrl.search}`);
  return NextResponse.next({ request: { headers: forwarded } });
}

export const config = {
  // Apply middleware to protect all paths except api endpoints that are public
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
