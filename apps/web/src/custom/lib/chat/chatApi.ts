/**
 * Browser-side client of the compact console. It talks only to the Next BFF
 * (`/api/chat/*`, `/api/core/*`) and types every payload with the typeshare
 * package (AGENTS rule 3: no hand-written DTOs).
 */

import type {
  AssignableUser,
  ChatConversationDto,
  ChatConversationPageDto,
  ChatFoldersDto,
  ChatReadDto,
  ChatSummaryDto,
  ChatViewCountsDto,
} from '@vantegrate/api-types';
import type { ChatViewKey } from '@/custom/components/chat/chatConsoleModel';

/** A non-2xx answer. `code` is the problem+json `code` the BFF keeps. */
export class ChatApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'ChatApiError';
  }
}

/** Fetch failed before any answer (offline, DNS, aborted). */
export class ChatNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatNetworkError';
  }
}

async function chatFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    throw new ChatNetworkError(err instanceof Error ? err.message : 'network');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      code?: unknown;
      message?: unknown;
      error?: unknown;
    };
    const text =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : `HTTP ${res.status}`;
    throw new ChatApiError(res.status, typeof body.code === 'string' ? body.code : null, text);
  }
  return (await res.json()) as T;
}

function postJson<T>(path: string, body?: unknown): Promise<T> {
  return chatFetch<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** T61 list filters of each view of the bar (all of them over open conversations but `all`). */
export function viewListParams(view: ChatViewKey): Record<string, string> {
  switch (view) {
    case 'all':
      return {};
    case 'open':
      return { is_closed: 'false' };
    case 'needs':
      return { needs_human: 'true', is_closed: 'false' };
    case 'agent':
      return { is_hitl: 'false', is_closed: 'false' };
    case 'mine':
      return { assigned_to: 'me', is_closed: 'false' };
    case 'unassigned':
      return { unassigned: 'true', is_closed: 'false' };
    case 'unread':
      return { unread: 'true', is_closed: 'false' };
  }
}

/** `limit` of the console list (T61 maximum). */
export const LIST_LIMIT = 100;

export function listConversations(view: ChatViewKey): Promise<ChatConversationPageDto> {
  const qs = new URLSearchParams({ limit: String(LIST_LIMIT), ...viewListParams(view) });
  return chatFetch(`/api/chat/conversations?${qs}`);
}

export function getViewCounts(): Promise<ChatViewCountsDto> {
  return chatFetch('/api/chat/views/counts');
}

export function listFolders(): Promise<ChatFoldersDto> {
  return chatFetch('/api/chat/folders');
}

/** Assignable operators: `GET /api/v1/users` through the core BFF. */
export async function listAssignableUsers(): Promise<AssignableUser[]> {
  const body = await chatFetch<{ users: AssignableUser[] }>('/api/core/v1/users');
  return body.users;
}

/** `userId: null` clears the assignment (T61). */
export function assignConversation(
  id: string,
  userId: string | null,
): Promise<ChatConversationDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/assign`, { userId });
}

export function markConversationRead(id: string, upTo: string): Promise<ChatReadDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/read`, { upTo });
}

export function summarizeConversation(id: string): Promise<ChatSummaryDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/summarize`);
}
