import type {
  ChangeEmailResponse,
  CloseSessionsResponse,
  DisplayNameRequest,
  DisplayNameResponse,
  MySessionsResponse,
  OwnEmailChangeRequest,
} from '@vantegrate/api-types';
import { parseError } from '@/core/setup/permissions/client';

/** A person renames themselves (user-profile S2). Rejects with `SetupApiError` (`message` is Spanish when the backend refuses the name). */
export async function renameSelf(displayName: string): Promise<DisplayNameResponse> {
  const res = await fetch('/api/account/display-name', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName } satisfies DisplayNameRequest),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as DisplayNameResponse;
}

export const SESSIONS_KEY = ['account', 'sessions'] as const;
export const EMAIL_CHANGE_KEY = ['account', 'email-change'] as const;

/** A call about one's own account; rejects with `SetupApiError`. */
async function mine(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  if (!res.ok) throw await parseError(res);
  return res;
}

export async function fetchSessions(signal?: AbortSignal): Promise<MySessionsResponse> {
  return (await mine('/api/account/sessions', { signal })).json() as Promise<MySessionsResponse>;
}

export async function closeSession(id: string): Promise<void> {
  await mine(`/api/account/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function closeOtherSessions(): Promise<CloseSessionsResponse> {
  const res = await mine('/api/account/sessions/close-others', { method: 'POST' });
  return (await res.json()) as CloseSessionsResponse;
}

export async function fetchEmailChange(signal?: AbortSignal): Promise<ChangeEmailResponse | null> {
  return (await mine('/api/account/email-change', { signal })).json() as Promise<ChangeEmailResponse | null>;
}

export async function requestEmailChange(input: OwnEmailChangeRequest): Promise<ChangeEmailResponse> {
  const res = await mine('/api/account/email-change', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as ChangeEmailResponse;
}

export async function resendEmailChange(): Promise<ChangeEmailResponse> {
  const res = await mine('/api/account/email-change/resend', { method: 'POST' });
  return (await res.json()) as ChangeEmailResponse;
}

export async function cancelEmailChange(): Promise<void> {
  await mine('/api/account/email-change', { method: 'DELETE' });
}
