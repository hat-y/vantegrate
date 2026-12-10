/** Where a user holding a temporary password (`mustChangePassword`, S29) must go. */
export const CHANGE_PASSWORD_PATH = '/account/password';

/**
 * The redirect target for the (app) layout, or null to render normally.
 * `path` is the requested path (`x-vantegrate-path`, set by the middleware for
 * every page request); without it nothing is redirected (the backend gate, 403
 * `PASSWORD_CHANGE_REQUIRED`, is the real enforcement; this is the UX).
 * The change page itself and logout stay reachable.
 */
export function passwordChangeRedirect(
  mustChangePassword: boolean | undefined,
  path: string | null | undefined,
): string | null {
  if (!mustChangePassword || !path) return null;
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  if (pathname === CHANGE_PASSWORD_PATH || pathname === '/api/auth/logout') return null;
  return CHANGE_PASSWORD_PATH;
}
