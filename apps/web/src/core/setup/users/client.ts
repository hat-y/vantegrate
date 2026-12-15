import type {
  ChangeEmailRequest,
  ChangeEmailResponse,
  DisplayNameRequest,
  DisplayNameResponse,
  InvitationStatusResponse,
  InviteUserRequest,
  InviteUserResponse,
  PasswordLinkResponse,
} from '@vantegrate/api-types';
import { parseError } from '../permissions/client';

/**
 * Setup → Usuarios client over the Next BFF (`/api/setup/users...`), which forwards to the Rust
 * `/api/v1/admin/users` routes. Wire DTOs are the typeshare types; the admin never sees a link,
 * a token or a password (user-onboarding S1, S2).
 */

/** Creates the user and emails them an invitation. Rejects with `SetupApiError` (`code` `EMAIL_NOT_SENT` = saved but not mailed). */
export async function inviteUser(input: InviteUserRequest): Promise<InviteUserResponse> {
  const res = await fetch('/api/setup/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as InviteUserResponse;
}

/** Whether the user's invitation is `pending` (never sent), `sent` or `accepted`. */
export async function fetchInvitationStatus(userId: string): Promise<InvitationStatusResponse> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/invitation`);
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as InvitationStatusResponse;
}

/** Emails the user an invitation (never set a password) or recovery link. */
export async function sendPasswordLink(userId: string): Promise<PasswordLinkResponse> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/password-link`, {
    method: 'POST',
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PasswordLinkResponse;
}

/** An administrator renames a user (user-profile S2). Rejects with `SetupApiError`. */
export async function renameUser(userId: string, displayName: string): Promise<DisplayNameResponse> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/display-name`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName } satisfies DisplayNameRequest),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as DisplayNameResponse;
}

async function adminPost<T>(userId: string, action: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/${action}`, {
    method: 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

/** Asks to change a person's email: the new address gets a link, the current one a notice (user-admin S2). */
export function changeUserEmail(userId: string, email: string): Promise<ChangeEmailResponse> {
  return adminPost(userId, 'email', { email } satisfies ChangeEmailRequest);
}

/** The person cannot log in and every session ends at once (user-admin S4). */
export function deactivateUser(userId: string): Promise<unknown> {
  return adminPost(userId, 'deactivate');
}

/** The person can log in again with the same password (user-admin S4). */
export function reactivateUser(userId: string): Promise<unknown> {
  return adminPost(userId, 'reactivate');
}

/** Closes every open session of the person without deactivating them (user-admin S5). */
export function revokeUserSessions(userId: string): Promise<unknown> {
  return adminPost(userId, 'sessions/revoke');
}

/** Email of the signed-in administrator, or `null` when it cannot be read (the backend still guards). */
export async function fetchMyEmail(): Promise<string | null> {
  const res = await fetch('/api/auth/me', { cache: 'no-store' });
  if (!res.ok) return null;
  const body = (await res.json()) as { user?: { email?: unknown } };
  return typeof body.user?.email === 'string' ? body.user.email.trim().toLowerCase() : null;
}

export const LOGIN_AS_GRANT = 'tool.login-as:execute';

/**
 * Whether the signed-in administrator may open «Ver como» (grant `tool.login-as:execute`, login-as
 * S3) and is not already in one (`actingAs`, nested views are refused). `false` when /me cannot be
 * read: the button is a convenience, the backend decides.
 */
export async function fetchCanLoginAs(): Promise<boolean> {
  const res = await fetch('/api/auth/me', { cache: 'no-store' });
  if (!res.ok) return false;
  const body = (await res.json()) as { user?: { permissions?: unknown }; actingAs?: unknown };
  const permissions = Array.isArray(body.user?.permissions) ? body.user.permissions : [];
  return permissions.includes(LOGIN_AS_GRANT) && !body.actingAs;
}

/** Opens «Ver como» as this person: the BFF swaps the session cookies. Rejects with `SetupApiError`. */
export async function startLoginAs(userId: string): Promise<{ success: true; expiresIn: number }> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/login-as`, { method: 'POST' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as { success: true; expiresIn: number };
}
