import { NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { adaptProblemResponse } from '@/core/lib/backend/problem';
import { REFRESH_COOKIE_NAME, SESSION_COOKIE_NAME } from '@/core/auth/session-cookie';
import {
  clearSessionCookies,
  readCookie,
  refreshSession,
  sessionCookieHeader,
  setSessionCookies,
  type SessionTokens,
} from '@/core/auth/sessionTokens';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/me: BFF over `GET /api/v1/auth/me` (`MeResponse`).
 *
 * The backend is the only authority. When it answers 401 for the session
 * cookie the BFF refreshes ONCE and retries; a refused refresh clears both
 * cookies (401), a refresh that merely failed keeps them. Any other failure
 * is relayed as an error, never as an empty permission list (callers fail
 * closed).
 */

const ME_TIMEOUT_MS = 5_000;

async function callMe(req: Request, session: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ME_TIMEOUT_MS);
  try {
    return await adaptProblemResponse(
      await backendFetch(req, '/api/v1/auth/me', {
        headers: { Cookie: sessionCookieHeader(session), Accept: 'application/json' },
        signal: controller.signal,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: Request) {
  const session = readCookie(req, SESSION_COOKIE_NAME);
  const refresh = readCookie(req, REFRESH_COOKIE_NAME);
  if (!session && !refresh) {
    return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  }

  let rotated: SessionTokens | null = null;
  let res: Response;
  try {
    res = session ? await callMe(req, session) : new Response(null, { status: 401 });
    if (res.status === 401 && refresh) {
      const outcome = await refreshSession(req, refresh);
      if (!outcome.ok && outcome.rejected) {
        const out = NextResponse.json({ error: 'Sesión expirada.' }, { status: 401 });
        clearSessionCookies(out);
        return out;
      }
      if (outcome.ok) {
        rotated = outcome.tokens;
        res = await callMe(req, outcome.tokens.accessToken);
      }
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: 'Upstream /me no disponible.',
        detail: err instanceof Error ? err.message : undefined,
      },
      { status: 502 },
    );
  }

  const body = (await res.json().catch(() => ({}))) as { message?: string };
  const out = res.ok
    ? NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
    : NextResponse.json(
        { error: body.message ?? 'No se pudo cargar /me.' },
        { status: res.status },
      );
  if (rotated) setSessionCookies(out, rotated);
  return out;
}
