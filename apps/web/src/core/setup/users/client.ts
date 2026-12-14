import type {
  DisplayNameRequest,
  DisplayNameResponse,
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
