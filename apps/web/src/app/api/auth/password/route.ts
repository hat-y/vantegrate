import { NextResponse } from 'next/server';
import type { ChangePasswordResponse } from '@vantegrate/api-types';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { adaptProblemResponse } from '@/core/lib/backend/problem';
import { REFRESH_COOKIE_NAME, SESSION_COOKIE_NAME } from '@/core/auth/session-cookie';
import {
  clearPasswordChangeHint,
  clearSessionCookies,
  readCookie,
  refreshSession,
  setSessionCookies,
  type SessionTokens,
} from '@/core/auth/sessionTokens';
import { requestOrigin } from '@/core/auth/requestOrigin';
import { weaknessFromErrors } from '@/core/auth/passwordStrength';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/password: BFF over `POST /api/v1/auth/password` (S29).
 *
 * Order: same-origin check (like logout: a cross-site page must not change a
 * password) -> session -> body -> backend. The backend needs BOTH cookies: the
 * refresh cookie tells it which session made the change (that one is kept, all
 * the others are revoked).
 *
 * Not `proxyToBackend`: its "401 -> refresh -> retry" would replay a wrong
 * current password a second time and burn the login failure budget twice. Here
 * the session is made usable BEFORE the call (a missing access cookie is
 * refreshed first) and a 401 is retried only when it is about the token, never
 * when it says the current password is wrong.
 */

const TIMEOUT_MS = 10_000;
/** D18 caps, checked here so an over-long value never reaches the backend. */
const MAX_PASSWORD_BYTES = 1024;
/** The `detail` of the backend's 401 for a wrong current password (ADR-0001 D68). */
const WRONG_CURRENT_DETAIL = 'Invalid credentials';

export const PASSWORD_MESSAGES = {
  foreign: 'Solicitud no permitida desde otro origen.',
  noSession: 'No autenticado.',
  expired: 'Sesión expirada.',
  badBody: 'Cuerpo de la petición inválido.',
  missing: 'Completá la contraseña actual y la nueva.',
  tooLong: 'Las contraseñas pueden tener hasta 1024 bytes.',
  wrongCurrent: 'La contraseña actual no es correcta.',
  rejected:
    'La nueva contraseña debe tener al menos 8 caracteres, ser distinta de la actual y no ser tu correo.',
  weak: 'La contraseña es demasiado débil. Elegí una más larga o variada.',
  rateLimited: 'Demasiados intentos. Esperá unos minutos e intentá de nuevo.',
  generic: 'No se pudo cambiar la contraseña.',
  unreachable: 'No se pudo contactar el servicio de autenticación.',
  timeout: 'El servicio de autenticación no responde. Intentá de nuevo en unos minutos.',
} as const;

function fail(
  message: string,
  status: number,
  extra: Record<string, unknown> = {},
  headers?: Record<string, string>,
) {
  return NextResponse.json({ error: message, ...extra }, { status, headers });
}

interface UpstreamResult {
  status: number;
  message?: string;
  code?: string;
  weakness: { level: number; hints: string[] } | null;
  revoked?: number;
  pointers: string[];
  retryAfter: string | null;
}

async function call(
  req: Request,
  session: string,
  refresh: string,
  payload: string,
): Promise<UpstreamResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const raw = await backendFetch(req, '/api/v1/auth/password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(session)}; ${REFRESH_COOKIE_NAME}=${encodeURIComponent(refresh)}`,
      },
      body: payload,
      signal: controller.signal,
    });
    // Compared with the backend's own wording, so it is read before the adapter translates it.
    const upstream = (await raw.clone().json().catch(() => null)) as {
      detail?: string;
      message?: string;
    } | null;
    const res = await adaptProblemResponse(raw);
    const body = (await res.json().catch(() => ({}))) as {
      code?: string;
      errors?: { pointer?: string; detail?: unknown }[];
    } & Partial<ChangePasswordResponse>;
    return {
      status: res.status,
      message: upstream?.detail ?? upstream?.message,
      code: body.code,
      weakness: weaknessFromErrors(body.errors),
      revoked: body.revoked,
      pointers: (body.errors ?? []).map((e) => e.pointer).filter((p): p is string => !!p),
      retryAfter: res.headers.get('retry-after'),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: Request) {
  if (requestOrigin(req) === 'foreign') return fail(PASSWORD_MESSAGES.foreign, 403);

  let session = readCookie(req, SESSION_COOKIE_NAME);
  let refresh = readCookie(req, REFRESH_COOKIE_NAME);
  if (!session && !refresh) return fail(PASSWORD_MESSAGES.noSession, 401);

  let input: { currentPassword?: unknown; newPassword?: unknown };
  try {
    input = (await req.json()) as typeof input;
  } catch {
    return fail(PASSWORD_MESSAGES.badBody, 400);
  }
  const { currentPassword, newPassword } = input ?? {};
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
    return fail(PASSWORD_MESSAGES.badBody, 400);
  }
  if (!currentPassword || !newPassword) return fail(PASSWORD_MESSAGES.missing, 400);
  if (
    Buffer.byteLength(currentPassword) > MAX_PASSWORD_BYTES ||
    Buffer.byteLength(newPassword) > MAX_PASSWORD_BYTES
  ) {
    return fail(PASSWORD_MESSAGES.tooLong, 400);
  }
  const payload = JSON.stringify({ currentPassword, newPassword });

  let rotated: SessionTokens | null = null;
  /** Refreshes the session; a response when the request must stop here. */
  const rotate = async (): Promise<NextResponse | null> => {
    if (!refresh) return fail(PASSWORD_MESSAGES.expired, 401);
    const outcome = await refreshSession(req, refresh);
    if (outcome.ok) {
      rotated = outcome.tokens;
      session = outcome.tokens.accessToken;
      refresh = outcome.tokens.refreshToken;
      return null;
    }
    if (outcome.rejected) {
      const out = fail(PASSWORD_MESSAGES.expired, 401);
      clearSessionCookies(out);
      return out;
    }
    return fail(PASSWORD_MESSAGES.unreachable, 502);
  };
  const reply = (out: NextResponse) => {
    if (out.ok) clearPasswordChangeHint(out);
    if (rotated) setSessionCookies(out, rotated);
    return out;
  };

  try {
    if (!session) {
      const stop = await rotate();
      if (stop) return stop;
    }
    // `refresh` may be absent here (session cookie only): the backend then revokes every session
    // because nothing identifies this one.
    let result = await call(req, session ?? '', refresh ?? '', payload);
    if (result.status === 401 && result.message !== WRONG_CURRENT_DETAIL && !rotated) {
      const stop = await rotate();
      if (stop) return stop;
      result = await call(req, session ?? '', refresh ?? '', payload);
    }

    if (result.status === 200) {
      return reply(
        NextResponse.json(
          { success: true, revoked: result.revoked ?? 0 },
          { headers: { 'Cache-Control': 'no-store' } },
        ),
      );
    }
    if (result.status === 400 && result.code === 'PASSWORD_TOO_WEAK') {
      return reply(
        fail(PASSWORD_MESSAGES.weak, 400, {
          code: 'PASSWORD_TOO_WEAK',
          pointers: result.pointers,
          ...(result.weakness ?? {}),
        }),
      );
    }
    if (result.status === 400) {
      return reply(fail(PASSWORD_MESSAGES.rejected, 400, { pointers: result.pointers }));
    }
    if (result.status === 401) {
      return result.message === WRONG_CURRENT_DETAIL
        ? reply(fail(PASSWORD_MESSAGES.wrongCurrent, 401, { code: 'WRONG_CURRENT_PASSWORD' }))
        : reply(fail(PASSWORD_MESSAGES.expired, 401));
    }
    if (result.status === 429) {
      return reply(
        fail(
          PASSWORD_MESSAGES.rateLimited,
          429,
          {},
          result.retryAfter ? { 'Retry-After': result.retryAfter } : undefined,
        ),
      );
    }
    return reply(fail(PASSWORD_MESSAGES.generic, result.status >= 500 ? 502 : result.status));
  } catch (error) {
    const aborted = (error as { name?: string })?.name === 'AbortError';
    return reply(fail(aborted ? PASSWORD_MESSAGES.timeout : PASSWORD_MESSAGES.unreachable, 502));
  }
}
