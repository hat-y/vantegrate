import 'server-only';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ActingAs, MeUser } from '@vantegrate/api-types';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { SafeError } from '@/core/lib/errors/userError';
import { VANTIOS_CONVERSATIONS_PERMISSION, VANTIOS_MODELS_PERMISSION } from '@/core/setup/vantiosSection';
import { SESSION_COOKIE_NAME, REFRESH_COOKIE_NAME, LOGIN_AS_COOKIE } from './session-cookie';
import {
  REFRESHED_MARKER_COOKIE,
  refreshRedirectPath,
  sessionCookieHeader,
} from './sessionTokens';

export const SETUP_MANAGE_PERMISSION = 'setup:manage';
/** Use VantiOS at all (the Rust API demands it on every `/api/v1/ai/*` route). */
export const VANTIOS_USE_PERMISSION = 'tool.vantios:execute';
export const VANTIOS_MODULE = 'vantios';

export type MeResult =
  | { kind: 'ok'; user: MeUser; modules: string[]; defaultAppSlug: string | null; actingAs?: ActingAs | null }
  /** No session cookie at all. */
  | { kind: 'no-session' }
  /** A session cookie the backend refuses (expired / revoked). */
  | { kind: 'rejected' }
  /** /me could not be loaded or is malformed (`denied`: a 403): callers must fail closed. */
  | { kind: 'error'; denied?: true };

const ME_TIMEOUT_MS = 5_000;

/**
 * Server-side `GET /api/v1/auth/me` for the current request (the Rust API is
 * the only authority on identity and permissions; no JWT is decoded here).
 * Memoized per request so the app layout and the Setup layout share one call.
 */
export const fetchMe = cache(async (): Promise<MeResult> => {
  const cookieStore = await cookies();
  const session = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!session) return { kind: 'no-session' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ME_TIMEOUT_MS);
  try {
    const res = await backendFetch(null, '/api/v1/auth/me', {
      headers: { Cookie: sessionCookieHeader(session), Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status === 401) return { kind: 'rejected' };
    if (res.status === 403) return { kind: 'error', denied: true };
    if (!res.ok) return { kind: 'error' };
    const body = (await res.json()) as {
      user?: Partial<MeUser>;
      modules?: unknown;
      defaultAppSlug?: unknown;
      actingAs?: Partial<ActingAs> | null;
    };
    const user = body?.user;
    if (
      !user ||
      typeof user.displayName !== 'string' ||
      !Array.isArray(user.permissions) ||
      !user.permissions.every((p) => typeof p === 'string')
    ) {
      return { kind: 'error' };
    }
    return {
      kind: 'ok',
      user: user as MeUser,
      modules: Array.isArray(body.modules)
        ? body.modules.filter((m): m is string => typeof m === 'string')
        : [],
      defaultAppSlug:
        typeof body.defaultAppSlug === 'string' && body.defaultAppSlug !== ''
          ? body.defaultAppSlug
          : null,
      actingAs:
        body.actingAs &&
        typeof body.actingAs.userDisplayName === 'string' &&
        typeof body.actingAs.adminDisplayName === 'string'
          ? { userDisplayName: body.actingAs.userDisplayName, adminDisplayName: body.actingAs.adminDisplayName }
          : null,
    };
  } catch {
    return { kind: 'error' };
  } finally {
    clearTimeout(timer);
  }
});

/** The chat is mounted only when the tenant is licensed AND the user holds the grant. */
export function canUseVantios(me: MeResult): boolean {
  return (
    me.kind === 'ok' &&
    me.modules.includes(VANTIOS_MODULE) &&
    me.user.permissions.includes(VANTIOS_USE_PERMISSION)
  );
}

/**
 * Setup › VantiOS › Modelos: the tenant is licensed AND `/me` lists the grant
 * `tool.vantios-models:execute` (included in the administrator sets, S26).
 */
export function canChooseVantiosModels(me: MeResult): boolean {
  return (
    me.kind === 'ok' &&
    me.modules.includes(VANTIOS_MODULE) &&
    me.user.permissions.includes(VANTIOS_MODELS_PERMISSION)
  );
}

/**
 * Setup › VantiOS › Conversaciones: the tenant is licensed AND `/me` lists the grant
 * `tool.vantios-conversations:execute` (included in the administrator sets, S27).
 */
export function canReadVantiosConversations(me: MeResult): boolean {
  return (
    me.kind === 'ok' &&
    me.modules.includes(VANTIOS_MODULE) &&
    me.user.permissions.includes(VANTIOS_CONVERSATIONS_PERMISSION)
  );
}

export function canManageSetup(me: MeResult): boolean {
  return me.kind === 'ok' && me.user.permissions.includes(SETUP_MANAGE_PERMISSION);
}

/**
 * Pages: leaves the current render when there is no usable session.
 * no cookie -> /login; rejected -> one refresh round trip (route handler, the
 * only place cookies can be rewritten), then the original path; a rejected
 * session right after a refresh -> logout (clears the cookies) so it cannot loop.
 * Never returns for `no-session` / `rejected`.
 */
export async function redirectWithoutSession(me: MeResult): Promise<void> {
  if (me.kind === 'no-session') redirect('/login');
  if (me.kind !== 'rejected') return;
  const cookieStore = await cookies();
  // A «Ver como» has no refresh cookie: its own refresh route renews (or ends) the view.
  const canRefresh =
    !!cookieStore.get(REFRESH_COOKIE_NAME)?.value || !!cookieStore.get(LOGIN_AS_COOKIE)?.value;
  const justRefreshed = !!cookieStore.get(REFRESHED_MARKER_COOKIE)?.value;
  if (canRefresh && !justRefreshed) {
    const path = (await headers()).get('x-vantegrate-path') ?? '/inicio';
    redirect(refreshRedirectPath(path));
  }
  redirect('/api/auth/logout');
}

/**
 * Page-level Setup gate. The Setup layout already gates on entry, but Next.js does not re-render a
 * layout on client navigation between sibling pages, so every Setup page calls this too.
 * `fetchMe` is request-cached, so this costs no extra /me call within one render.
 */
export async function requireSetupManage(): Promise<void> {
  const me = await fetchMe();
  if (me.kind === 'no-session' || me.kind === 'rejected') {
    await redirectWithoutSession(me);
  }
  // A failed read is not a missing permission: the error screen offers to retry.
  if (me.kind === 'error' && !me.denied) throw new SafeError('No se pudo cargar tu sesión.');
  if (!canManageSetup(me)) redirect('/inicio');
}
