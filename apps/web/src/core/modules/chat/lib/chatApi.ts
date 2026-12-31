/**
 * Browser-side client of the compact console. It talks only to the Next BFF
 * (`/api/chat/*`, `/api/core/*`) and types every payload with the typeshare
 * package (AGENTS rule 3: no hand-written DTOs).
 */

import type {
  ChatAssignRequestDto,
  ChatBlockStateDto,
  ChatBlockedListDto,
  ChatConversationDto,
  ChatConversationPageDto,
  ChatCustomerLinkDto,
  ChatDisplayNameDto,
  ChatFoldersDto,
  ChatMessagePageDto,
  ChatOperatorsDto,
  ChatReadDto,
  ChatReadRequestDto,
  ChatSummaryDto,
  ChatViewCountsDto,
} from '@vantegrate/api-types';
import type { ChatConsoleMode, ChatViewKey } from '@/core/modules/chat/components/chatConsoleModel';
import {
  arconteListParams,
  NO_FILTERS,
  type ArconteFilters,
  type ConsoleViewKey,
} from '@/core/modules/arconte/lib/console';
import { NETWORK_COPY, SafeError, errorText } from '@/core/lib/errors/userError';

/** A non-2xx answer. `code` is the problem+json `code` the BFF keeps. */
export class ChatApiError extends SafeError {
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
export class ChatNetworkError extends SafeError {
  constructor(message: string) {
    super(message);
    this.name = 'ChatNetworkError';
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

async function chatFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new ChatNetworkError(NETWORK_COPY);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      code?: unknown;
      message?: unknown;
      error?: unknown;
    };
    const code = typeof body.code === 'string' ? body.code : null;
    const detail = typeof body.message === 'string' ? body.message : body.error;
    throw new ChatApiError(res.status, code, errorText({ status: res.status, code, detail }));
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
    default:
      // The Arconte views have their own params (`arconteListParams`).
      return {};
  }
}

/** `limit` of the console list (T61 maximum). */
export const LIST_LIMIT = 100;

export interface ListConversationsArgs {
  view: ChatViewKey;
  /** Arconte mode: `scope=arconte`, the Arconte views and the Canal/Estado/Proveedor filters. */
  mode?: ChatConsoleMode;
  filters?: ArconteFilters;
  /** Server-side text search (`search` param of the list route). */
  search?: string;
  /** Folder ids and `none` (comma separated), or `any`; absent or `all` asks for every folder. */
  folder?: string;
  /** The filter panel's parameters (`listAsk`). */
  panel?: Record<string, string>;
  /** `nextCursor` of the previous page. */
  cursor?: string;
  /** Aborted when the view or the search changes, so the old page cannot land late. */
  signal?: AbortSignal;
}

/** What the list asks for, without the page: the folder counts ask the same. */
export type ListFilters = Pick<ListConversationsArgs, 'view' | 'filters' | 'search' | 'panel'>;

/** What the view, the search and the Arconte filters send. */
export function listFilterParams(
  mode: ChatConsoleMode,
  { view, filters = NO_FILTERS, search }: Omit<ListFilters, 'panel'>,
): Record<string, string> {
  const term = search?.trim();
  // A search looks in every conversation of the scope: the view does not apply to it.
  const params =
    mode === 'arconte'
      ? arconteListParams(term ? 'all' : (view as ConsoleViewKey), filters)
      : viewListParams(view);
  return term ? { ...params, search: term } : params;
}

export function listConversations({
  mode = 'sellium',
  cursor,
  signal,
  folder,
  panel,
  ...list
}: ListConversationsArgs): Promise<ChatConversationPageDto> {
  const qs = new URLSearchParams({
    limit: String(LIST_LIMIT),
    ...listFilterParams(mode, list),
    ...panel,
  });
  // Only the list: the folder counts are of every folder.
  if (folder && folder !== 'all') qs.set('folder', folder);
  if (cursor) qs.set('cursor', cursor);
  return chatFetch<ChatConversationPageDto>(`/api/chat/conversations?${qs}`, { signal });
}

export function getConversation(id: string, signal?: AbortSignal): Promise<ChatConversationDto> {
  return chatFetch(`/api/chat/conversations/${encodeURIComponent(id)}`, { signal });
}

const SCOPE: Record<ChatConsoleMode, string> = { sellium: '', arconte: '?scope=arconte' };

/** In Arconte mode the counts carry `arconte`: the conversations of each Arconte view. */
export function getViewCounts(mode: ChatConsoleMode = 'sellium'): Promise<ChatViewCountsDto> {
  return chatFetch<ChatViewCountsDto>(`/api/chat/views/counts${SCOPE[mode]}`);
}

/** Query string of the folders: the filters of the list to count, or only the scope. */
export function folderListQuery(mode: ChatConsoleMode, list?: ListFilters): string {
  if (!list) return SCOPE[mode];
  const qs = new URLSearchParams({ ...listFilterParams(mode, list), ...list.panel }).toString();
  return qs ? `?${qs}` : '';
}

export function listFolders(
  mode: ChatConsoleMode = 'sellium',
  list?: ListFilters,
): Promise<ChatFoldersDto> {
  return chatFetch(`/api/chat/folders${folderListQuery(mode, list)}`);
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

export function summarizeConversation(id: string): Promise<ChatSummaryDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/summarize`);
}

export function closeConversation(id: string): Promise<ChatConversationDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/close`);
}

export function reopenConversation(id: string): Promise<ChatConversationDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/reopen`);
}

/** Clears the pending request for a person without taking the conversation. */
export function discardConversation(id: string): Promise<ChatConversationDto> {
  return postJson(`/api/chat/conversations/${encodeURIComponent(id)}/discard`);
}

export function renameConversation(id: string, displayName: string): Promise<ChatDisplayNameDto> {
  return chatFetch(`/api/chat/display-name/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
}

/** Files the conversation in a folder (`null`: "Sin carpeta"). */
export function fileConversation(id: string, folderId: string | null): Promise<unknown> {
  return chatFetch(`/api/chat/folder/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderId }),
  });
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
export function getBlockState(id: string): Promise<ChatBlockStateDto> {
  return chatFetch(`/api/chat/block/${encodeURIComponent(id)}`);
}

export function blockContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/block/${encodeURIComponent(id)}`, {});
}

export function unblockContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/unblock/${encodeURIComponent(id)}`, {});
}

export function listBlockedContacts(): Promise<ChatBlockedListDto> {
  return chatFetch('/api/chat/blocked');
}

export function unblockBlockedContact(id: string): Promise<ChatBlockStateDto> {
  return postJson(`/api/chat/blocked/${encodeURIComponent(id)}/unblock`, {});
}

/** The Customer whose phone matches this WhatsApp conversation. */
export function getCustomerLink(id: string): Promise<ChatCustomerLinkDto> {
  return chatFetch(`/api/chat/customer/${encodeURIComponent(id)}`);
}

export function listMessages(id: string, { since, limit, order, cursor }: ListMessagesArgs = {}): Promise<ChatMessagePageDto> {
  const qs = new URLSearchParams();
  if (limit) qs.set('limit', String(limit));
  if (since) qs.set('since', since);
  if (order) qs.set('order', order);
  if (cursor) qs.set('cursor', cursor);
  const query = qs.size > 0 ? `?${qs}` : '';
  return chatFetch(`/api/chat/conversations/${encodeURIComponent(id)}/messages${query}`, { cache: 'no-store' });
}
