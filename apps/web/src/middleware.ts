import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { passwordChangeRedirect } from '@/core/auth/passwordGate';
import { publicRedirectUrl } from '@/core/auth/publicRedirect';
import { PASSWORD_CHANGE_COOKIE } from '@/core/auth/session-cookie';
import { loadChatChannel } from '@/core/modules/web-chat/loadChannel';
import { CHAT_API_PATHS, CHAT_CHANNEL_HEADER, CHAT_PAGE_PREFIX, chatPagePolicy, frameAncestors, isChannelKey } from '@/core/security/chatWeb';
import { CSP_HEADER, CSP_REPORT_PATH, contentSecurityPolicy } from '@/core/security/csp';
import { refuseForeignChange } from '@/core/security/origin';

function redirectTo(req: NextRequest, path: string, status: 307 | 308 = 307) {
  return NextResponse.redirect(publicRedirectUrl(req, path), status);
}

/**
 * Password-link pages (user-onboarding S1, S2): reachable with no session, and a stale refresh
 * cookie must not bounce them through /api/auth/refresh (which would land on /login).
 */
const PASSWORD_LINK_PAGES = ['/olvide-contrasena', '/restablecer-contrasena', '/confirmar-email'];

/**
 * The web chat page of a company (S32). Public: it reads no session and redirects nowhere,
 * whatever cookies the visitor brings.
 */
async function chatPage(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const key = pathname.startsWith(CHAT_PAGE_PREFIX) ? pathname.slice(CHAT_PAGE_PREFIX.length) : '';
  const channel = isChannelKey(key) ? await loadChatChannel(req.headers, key) : null;
  const development = process.env.NODE_ENV === 'development';
  const csp = chatPagePolicy(
    btoa(crypto.randomUUID()),
    development,
    frameAncestors(channel?.open ? channel.sites : [], development),
  );
  const forwarded = new Headers(req.headers);
  forwarded.delete(CSP_HEADER);
  forwarded.set('content-security-policy', csp);
  // Never the visitor's own: the page trusts this one.
  forwarded.delete(CHAT_CHANNEL_HEADER);
  if (channel) forwarded.set(CHAT_CHANNEL_HEADER, encodeURIComponent(JSON.stringify(channel)));
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

// Only the web chat page is answered asynchronously (it asks the API for the channel); every
// other answer is immediate, which is how the rest is typed.
export function middleware(req: NextRequest): NextResponse;
export function middleware(req: NextRequest): NextResponse | Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  const sessionToken = req.cookies.get('vantegrate_session')?.value;

  // Before anything else: no redirect or asset shortcut may skip it.
  const refused = refuseForeignChange(req, pathname);
  if (refused) return refused;

  if (pathname.toLowerCase().startsWith(CHAT_PAGE_PREFIX)) return chatPage(req);

  // ---------------------------------------------------------------------------
  // Legacy URL migration (sellium-product-setup, PR-3 + runtime fix).
  // The canonical URL for the *inbox list* is /sellium/chat-console.
  // /chat/inbox (the legacy inbox URL) redirects 308 to it.
  // /chat/inbox/<id> redirects to /sellium/chat-console/<id> so the
  // shared layout can keep the sidebar mounted across opens.
  // ---------------------------------------------------------------------------
  if (pathname === '/chat/inbox') {
    return redirectTo(req, `/sellium/chat-console${req.nextUrl.search}`, 308);
  }

  const legacyThread = pathname.match(/^\/chat\/inbox\/([^/]+)$/);
  if (legacyThread) {
    return redirectTo(req, `/sellium/chat-console/${legacyThread[1]}${req.nextUrl.search}`, 308);
  }

  // Define public paths
  const isPublicPath =
    pathname === '/login' ||
    PASSWORD_LINK_PAGES.includes(pathname) ||
    pathname === '/health' ||                 // deploy smoke (see deploy.sh on the VM)
    pathname.startsWith('/api/auth') ||
    pathname === CSP_REPORT_PATH ||           // browsers report with or without a session
    pathname.startsWith('/api/health') ||     // Docker HEALTHCHECK inside the container
    pathname === '/api/version' ||            // a tab left open asks it with its session expired
    pathname.startsWith('/chat/') ||          // kept during migration window
    pathname.startsWith('/sellium/') ||       // Sellium routes (dev bypass)
    pathname.startsWith('/api/core/') ||       // BFF proxy to the backend
    // The public chat API: only `next dev` sees it (next.config.ts).
    (process.env.NODE_ENV === 'development' && CHAT_API_PATHS.includes(pathname));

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
  if (!sessionToken && refreshToken && !pathname.startsWith('/api/') && pathname !== '/login' && !PASSWORD_LINK_PAGES.includes(pathname)) {
    const next = encodeURIComponent(`${pathname}${req.nextUrl.search}`);
    return redirectTo(req, `/api/auth/refresh?next=${next}`);
  }

  // If no session token is present and trying to access private path, redirect to login
  if (!sessionToken && !isPublicPath) {
    return redirectTo(req, `/login${req.nextUrl.search}`);
  }

  // A temporary password (S29): pages go to the change page here, as a plain redirect, so no
  // layout has to redirect during a client navigation. Hint cookie set by login; the (app)
  // layout and the backend gate stay the real enforcement.
  if (
    sessionToken &&
    req.cookies.get(PASSWORD_CHANGE_COOKIE)?.value === '1' &&
    !pathname.startsWith('/api/') &&
    !PASSWORD_LINK_PAGES.includes(pathname)
  ) {
    const target = passwordChangeRedirect(true, pathname);
    if (target) return redirectTo(req, target);
  }

  // Logged-in users go to the landing route (/inicio), which picks the app: last used, group
  // default, first visible, or "sin aplicaciones". Never a hard-coded app.
  if (sessionToken && pathname === '/login') {
    return redirectTo(req, `/inicio${req.nextUrl.search}`);
  }

  if (pathname === '/') {
    return redirectTo(req, `/inicio${req.nextUrl.search}`);
  }

  // Server components read the requested path to come back after a refresh.
  const forwarded = new Headers(req.headers);
  forwarded.delete(CHAT_CHANNEL_HEADER);
  forwarded.set('x-vantegrate-path', `${pathname}${req.nextUrl.search}`);
  if (pathname.startsWith('/api/')) return NextResponse.next({ request: { headers: forwarded } });

  const csp = contentSecurityPolicy(btoa(crypto.randomUUID()), process.env.NODE_ENV === 'development');
  // Next takes the nonce from the request's policy, preferring the enforced name: drop the client's.
  forwarded.delete('content-security-policy');
  forwarded.set(CSP_HEADER, csp);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set(CSP_HEADER, csp);
  response.headers.set('Reporting-Endpoints', `csp="${CSP_REPORT_PATH}"`);
  return response;
}

export const config = {
  // Node: the chat page asks the API for its sites with the company's Host.
  runtime: 'nodejs',
  // Every path but build files: the origin check must reach every API route and server action.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
