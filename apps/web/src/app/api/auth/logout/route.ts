import { NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { REFRESH_COOKIE_NAME } from '@/core/auth/session-cookie';
import { clearSessionCookies, readCookie } from '@/core/auth/sessionTokens';

/**
 * Logout: revokes the refresh token family in the Rust API
 * (`POST /api/v1/auth/logout {refreshToken}`) and ALWAYS clears both cookies,
 * even when the backend call fails (the user must be able to leave).
 */

const LOGOUT_TIMEOUT_MS = 5_000;

async function revokeUpstream(req: Request): Promise<void> {
  const refreshToken = readCookie(req, REFRESH_COOKIE_NAME);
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

export async function POST(req: Request) {
  await revokeUpstream(req);
  const response = NextResponse.json({
    success: true,
    message: 'Sesión cerrada correctamente.',
  });
  clearSessionCookies(response);
  return response;
}

/**
 * GET variant: `(app)/layout.tsx` redirects here when the session is no longer
 * usable; clearing the cookies is what breaks the redirect loop with the
 * middleware.
 */
export async function GET(req: Request): Promise<NextResponse> {
  await revokeUpstream(req);
  const response = NextResponse.redirect(new URL('/login', req.url), 307);
  clearSessionCookies(response);
  return response;
}
