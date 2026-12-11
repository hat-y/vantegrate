/**
 * Browser-side client of the compact console. It talks only to the Next BFF
 * (`/api/chat/*`, `/api/core/*`) and types every payload with the typeshare
 * package (AGENTS rule 3: no hand-written DTOs).
 */

import type {
  ChatAssignRequestDto,
  ChatBlockStateDto,
  ChatBlockedListDto,
  ChatClosedDto,
  ChatCustomerLinkDto,
  ChatConversationDto,
  ChatConversationPageDto,
  ChatFoldersDto,
  ChatMessagePageDto,
  ChatOperatorsDto,
  ChatReadDto,
  ChatReadRequestDto,
  ChatSummaryDto,
  ChatViewCountsDto,
} from '@vantegrate/api-types';
import type { ChatViewKey } from '@/core/modules/chat/components/chatConsoleModel';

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
    // react-query treats AbortError as a cancel. Wrapping it would surface a failed list.
    if (err instanceof Error && err.name === 'AbortError') throw err;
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
    case 'team':
      return { assigned: 'true', is_closed: 'false' };
    case 'unread':
      return { unread: 'true', is_closed: 'false' };
    case 'closed':
      return { is_closed: 'true' };
  }
}

/** `limit` of the console list (T61 maximum). */
export const LIST_LIMIT = 100;

export interface ListConversationsArgs {
  view: ChatViewKey;
  /** Server-side text search (`search` param of the list route). */
  search?: string;
  /**
   * Extra list params (`channel`, `folder`, `is_hitl`, `needs_human`, `is_closed`, `name`,
   * `phone`). A key here overrides the view's own value of the same param.
   */
  filter?: Record<string, string>;
  /** `nextCursor` of the previous page. */
  cursor?: string;
  /** Cancels the request when the view changes or the poll starts another tick. */
  signal?: AbortSignal;
}

export function listConversations({
  view,
  search,
  filter,
  cursor,
  signal,
}: ListConversationsArgs): Promise<ChatConversationPageDto> {
  const qs = new URLSearchParams({
    limit: String(LIST_LIMIT),
    ...viewListParams(view),
    ...filter,
  });
  const term = search?.trim();
  if (term) qs.set('search', term);
  if (cursor) qs.set('cursor', cursor);
  return chatFetch(`/api/chat/conversations?${qs}`, { signal });
}

export function getConversation(id: string): Promise<ChatConversationDto> {
  return chatFetch(`/api/chat/conversations/${encodeURIComponent(id)}`);
}

export function getViewCounts(): Promise<ChatViewCountsDto> {
  return chatFetch('/api/chat/views/counts');
}

export function listFolders(): Promise<ChatFoldersDto> {
  return chatFetch('/api/chat/folders');
}

/** People the conversation can be assigned to, and who the caller is (D63). */
export function listOperators(): Promise<ChatOperatorsDto> {
  return chatFetch('/api/chat/operators');
}

/**
 * Body of the assign route. typeshare renders the nullable `userId` as optional;
 * the API requires the member and `null` clears the assignment (T61).
 */
type AssignBody = Omit<ChatAssignRequestDto, 'userId'> & { userId: string | null };

export function patchClosed(id: string, isClosed: boolean): Promise<ChatClosedDto> {
  return chatFetch(`/api/chat/closed/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isClosed }),
  });
}

export function patchDisplayName(id: string, displayName: string): Promise<ChatConversationDto> {
  return chatFetch(`/api/chat/display-name/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
}

export function assignConversation(
  id: string,
  userId: string | null,
): Promise<ChatConversationDto> {
  const body: AssignBody = { userId };
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/assign`, body);
}

export function markConversationRead(id: string, upTo: string): Promise<ChatReadDto> {
  const body: ChatReadRequestDto = { upTo };
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/read`, body);
}

export function getBlockState(id: string): Promise<ChatBlockStateDto> {
  return chatFetch(`/api/chat/block/${encodeURIComponent(id)}`, { cache: 'no-store' });
}

export function blockContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/block/${encodeURIComponent(id)}`, {});
}

export function unblockContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/unblock/${encodeURIComponent(id)}`, {});
}

export function unblockBlockedContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/blocked/${encodeURIComponent(id)}/unblock`, {});
}

export function listBlockedContacts(): Promise<ChatBlockedListDto> {
  return chatFetch('/api/chat/blocked', { cache: 'no-store' });
}

/** 404 when this contact has no Customer record. */
export function getCustomerLink(id: string): Promise<ChatCustomerLinkDto> {
  return chatFetch(`/api/chat/customer/${encodeURIComponent(id)}`, { cache: 'no-store' });
}

export function summarizeConversation(id: string): Promise<ChatSummaryDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/summarize`);
}

export interface ListMessagesArgs {
  /** RFC 3339 instant; messages from it on, inclusive (D65): the poll of the thread dedupes by id. */
  since?: string;
  /** `desc` = the newest `limit` messages (still oldest -> newest); with `cursor`, the page before it. */
  order?: 'desc';
  cursor?: string;
  limit?: number;
}

/** One page of the thread, oldest first (`GET .../messages`, T61 `limit` 1..200). */
export function listMessages(id: string, { since, limit, order, cursor }: ListMessagesArgs = {}): Promise<ChatMessagePageDto> {
  const qs = new URLSearchParams();
  if (limit) qs.set('limit', String(limit));
  if (since) qs.set('since', since);
  if (order) qs.set('order', order);
  if (cursor) qs.set('cursor', cursor);
  const query = qs.size > 0 ? `?${qs}` : '';
  return chatFetch(`/api/chat/conversations/${encodeURIComponent(id)}/messages${query}`, { cache: 'no-store' });
}
