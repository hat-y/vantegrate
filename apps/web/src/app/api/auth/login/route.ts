import { NextRequest, NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { isInView } from '@/core/auth/loginAs';
import {
  clearPasswordChangeHint,
  sessionCookieHeader,
  setPasswordChangeHint,
  setSessionCookies,
  clearViewCookies,
  tokensFromPayload,
} from '@/core/auth/sessionTokens';

/**
 * Email + password login against the Rust API (`POST /api/v1/auth/login`,
 * S12). The tenant comes from the public Host, forwarded by `backendFetch`.
 *
 * Success sets the session cookie (access token) and the refresh cookie
 * (HttpOnly) from the typeshare `LoginResponse` and returns `{success,
 * expiresIn}`. Every failure sets nothing and answers a Spanish `{error}`.
 */

const LOGIN_TIMEOUT_MS = 5_000;
/** D18 caps, checked here so an over-long value never reaches the backend. */
const MAX_EMAIL_BYTES = 254;
const MAX_PASSWORD_BYTES = 1024;

export const LOGIN_MESSAGES = {
  badBody: 'Cuerpo de la petición inválido.',
  missing: 'Por favor, introduce tu correo y contraseña.',
  invalid: 'Correo o contraseña incorrectos.',
  rateLimited:
    'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá de nuevo.',
  generic: 'Error de autenticación.',
  unreachable: 'No se pudo contactar el servicio de autenticación.',
  timeout: 'El servicio de autenticación no responde. Intentá de nuevo en unos minutos.',
  badResponse: 'Respuesta inválida del servicio de autenticación.',
} as const;

function fail(message: string, status: number, headers?: Record<string, string>) {
  return NextResponse.json({ error: message }, { status, headers });
}

/** Whether /me says the temporary password is still in place; any failure means "unknown" (false). */
async function mustChangePassword(req: NextRequest, accessToken: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
  try {
    const res = await backendFetch(req, '/api/v1/auth/me', {
      headers: { Cookie: sessionCookieHeader(accessToken), Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as {
      user?: { mustChangePassword?: unknown };
    } | null;
    return body?.user?.mustChangePassword === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: NextRequest) {
  let body: { email?: unknown; password?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail(LOGIN_MESSAGES.badBody, 400);
  }

  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!email || !password) return fail(LOGIN_MESSAGES.missing, 400);
  if (
    Buffer.byteLength(email) > MAX_EMAIL_BYTES ||
    Buffer.byteLength(password) > MAX_PASSWORD_BYTES
  ) {
    return fail(LOGIN_MESSAGES.invalid, 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
  // The API names the device of the session from it (only login and refresh send it).
  const agent = req.headers.get('user-agent');
  let upstream: Response;
  try {
    upstream = await backendFetch(req, '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(agent ? { 'User-Agent': agent } : {}) },
      body: JSON.stringify({ email, password }),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = (error as { name?: string })?.name === 'AbortError';
    return fail(aborted ? LOGIN_MESSAGES.timeout : LOGIN_MESSAGES.unreachable, 502);
  } finally {
    clearTimeout(timer);
  }

  if (upstream.status === 401 || upstream.status === 403) {
    return fail(LOGIN_MESSAGES.invalid, 401);
  }
  if (upstream.status === 429) {
    const retryAfter = upstream.headers.get('retry-after');
    return fail(LOGIN_MESSAGES.rateLimited, 429, retryAfter ? { 'Retry-After': retryAfter } : undefined);
  }
  if (upstream.status === 400) return fail(LOGIN_MESSAGES.invalid, 400);
  if (!upstream.ok) {
    return fail(LOGIN_MESSAGES.generic, upstream.status >= 500 ? 502 : upstream.status);
  }

  const tokens = tokensFromPayload(await upstream.json().catch(() => null));
  if (!tokens) return fail(LOGIN_MESSAGES.badResponse, 502);

  const response = NextResponse.json({ success: true, expiresIn: tokens.expiresIn });
  setSessionCookies(response, tokens);
  // A fresh sign-in never inherits a «Ver como» left over from another session.
  if (isInView(req)) clearViewCookies(response);
  // Set the first-login hint, or clear a leftover one from a previous user on this browser.
  if (await mustChangePassword(req, tokens.accessToken)) setPasswordChangeHint(response);
  else clearPasswordChangeHint(response);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
