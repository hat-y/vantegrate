import type {
  ChangeEmailRequest,
  ChangeEmailResponse,
  PersonDetails,
  InvitationStatusResponse,
  InviteUserRequest,
  InviteUserResponse,
  PasswordLinkResponse,
} from '@vantegrate/api-types';
import type { DetailsBody } from '@/core/account/details';
import { parseError } from '../permissions/client';
import type { Me } from '../queryKeys';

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

export const invitationQueryKey = (userId: string) => ['setup', 'users', 'invitation', userId] as const;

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

/** An administrator writes the name, job title and phone of a person (S13). Rejects with `SetupApiError`. */
export async function saveUserDetails(userId: string, details: DetailsBody): Promise<PersonDetails> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/details`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(details),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PersonDetails;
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

/** Email of the signed-in administrator, from `/api/auth/me`, or `null` (the backend still guards). */
export function myEmailOf(me: Me): string | null {
  return typeof me.user?.email === 'string' ? me.user.email.trim().toLowerCase() : null;
}

export const LOGIN_AS_GRANT = 'tool.login-as:execute';

/**
 * Whether the signed-in administrator may open «Ver como» (grant `tool.login-as:execute`, login-as
 * S3) and is not already in one (`actingAs`, nested views are refused). The button is a
 * convenience, the backend decides.
 */
export function canLoginAsOf(me: Me): boolean {
  const permissions = Array.isArray(me.user?.permissions) ? me.user.permissions : [];
  return permissions.includes(LOGIN_AS_GRANT) && !me.actingAs;
}

/** Changing another person's photo takes both (S19f); the backend decides. */
export function canChangePhotosOf(me: Me): boolean {
  const permissions = Array.isArray(me.user?.permissions) ? me.user.permissions : [];
  return permissions.includes('setup:manage') && permissions.includes('tool.user-photos:execute');
}

/** Opens «Ver como» as this person: the BFF swaps the session cookies. Rejects with `SetupApiError`. */
export async function startLoginAs(userId: string): Promise<{ success: true; expiresIn: number }> {
  const res = await fetch(`/api/setup/users/${encodeURIComponent(userId)}/login-as`, { method: 'POST' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as { success: true; expiresIn: number };
}
