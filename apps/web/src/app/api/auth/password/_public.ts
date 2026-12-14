import { NextResponse } from 'next/server';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { adaptProblemResponse } from '@/core/lib/backend/problem';
import { weaknessFromErrors } from '@/core/auth/passwordStrength';

/**
 * Shared by the PUBLIC password-link BFF routes (forgot / token / reset; user-onboarding S2, S4).
 * No session: the tenant comes from the public Host, forwarded by `backendFetch` like login.
 * The link the backend emails is built from its own config, never from anything the client sends.
 */

const TIMEOUT_MS = 10_000;
/** D18 caps, checked here so an over-long value never reaches the backend. */
export const MAX_EMAIL_BYTES = 254;
export const MAX_PASSWORD_BYTES = 1024;

export const PUBLIC_PASSWORD_MESSAGES = {
  foreign: 'Solicitud no permitida desde otro origen.',
  badBody: 'Cuerpo de la petición inválido.',
  missingEmail: 'Ingresá tu correo electrónico.',
  missingPassword: 'Ingresá la contraseña nueva.',
  rejected:
    'La contraseña debe tener al menos 8 caracteres y no ser tu correo. Elegí otra.',
  weak: 'La contraseña es demasiado débil. Elegí una más larga o variada.',
  expired: 'El enlace venció.',
  invalid: 'El enlace no es válido o ya se usó.',
  rateLimited: 'Hiciste demasiados pedidos. Esperá unos minutos e intentá de nuevo.',
  generic: 'No se pudo completar la acción. Intentá de nuevo.',
  unreachable: 'No se pudo contactar el servicio de autenticación.',
  timeout: 'El servicio de autenticación no responde. Intentá de nuevo en unos minutos.',
} as const;

export function fail(
  message: string,
  status: number,
  extra: Record<string, unknown> = {},
  headers?: Record<string, string>,
): NextResponse {
  return NextResponse.json(
    { error: message, ...extra },
    { status, headers: { 'Cache-Control': 'no-store', ...headers } },
  );
}

export interface Upstream {
  status: number;
  code?: string;
  body: Record<string, unknown>;
  retryAfter: string | null;
}

/** Calls the backend; a timeout or an unreachable backend comes back as a ready 504 / 502 response. */
export async function callBackend(
  req: Request,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<{ ok: true; upstream: Upstream } | { ok: false; response: NextResponse }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const raw = await backendFetch(req, path, {
      method: init.method,
      headers: {
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
    const res = await adaptProblemResponse(raw);
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: true,
      upstream: {
        status: res.status,
        code: typeof body.code === 'string' ? body.code : undefined,
        body: body && typeof body === 'object' ? body : {},
        retryAfter: res.headers.get('retry-after'),
      },
    };
  } catch (error) {
    const aborted = (error as { name?: string })?.name === 'AbortError';
    return {
      ok: false,
      response: aborted
        ? fail(PUBLIC_PASSWORD_MESSAGES.timeout, 504)
        : fail(PUBLIC_PASSWORD_MESSAGES.unreachable, 502),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The failure every public route answers for a non-success backend status. */
export function relayFailure(u: Upstream): NextResponse {
  const m = PUBLIC_PASSWORD_MESSAGES;
  if (u.status === 410 && u.code === 'LINK_EXPIRED') return fail(m.expired, 410, { code: 'LINK_EXPIRED' });
  if (u.status === 410 || u.status === 404) return fail(m.invalid, 410, { code: 'LINK_INVALID' });
  if (u.status === 429) {
    return fail(m.rateLimited, 429, {}, u.retryAfter ? { 'Retry-After': u.retryAfter } : undefined);
  }
  if (u.status === 400 && u.code === 'PASSWORD_TOO_WEAK') {
    const weakness = weaknessFromErrors(u.body.errors as { detail?: unknown }[] | undefined);
    return fail(m.weak, 400, { code: 'PASSWORD_TOO_WEAK', ...(weakness ?? {}) });
  }
  if (u.status === 400) return fail(m.rejected, 400);
  return fail(m.generic, u.status >= 500 ? 502 : u.status);
}
