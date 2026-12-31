'use client';

/** react-query hooks of the compact console (data layer, T31). */

import { useEffect } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  type InfiniteData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { ChatConversationDto, ChatConversationPageDto } from '@vantegrate/api-types';
import type { ChatConsoleMode, ChatViewKey } from '@/core/modules/chat/components/chatConsoleModel';
import type { ArconteFilters } from '@/core/modules/arconte/lib/console';
import {
  assignConversation,
  closeConversation,
  discardConversation,
  fileConversation,
  folderListQuery,
  type ListFilters,
  renameConversation,
  reopenConversation,
  getViewCounts,
  listConversations,
  listFolders,
  listOperators,
  markConversationRead,
  summarizeConversation,
} from './chatApi';

export const chatKeys = {
  all: ['chat-console'] as const,
  conversations: (
    view: ChatViewKey,
    search: string,
    mode: ChatConsoleMode = 'sellium',
    filters?: ArconteFilters,
    folder = 'all',
    panel: Record<string, string> = {},
  ) => {
    const key =
      mode === 'arconte'
        ? (['chat-console', 'conversations', view, search, 'arconte', filters ?? null] as const)
        : (['chat-console', 'conversations', view, search] as const);
    // Without a folder or a panel filter the key is the one the empty pane reads.
    const narrowed = { ...panel, ...(folder === 'all' ? {} : { folder }) };
    return Object.keys(narrowed).length === 0 ? key : ([...key, narrowed] as const);
  },
  counts: (mode: ChatConsoleMode = 'sellium') =>
    mode === 'arconte'
      ? (['chat-console', 'view-counts', 'arconte'] as const)
      : (['chat-console', 'view-counts'] as const),
  folders: (mode: ChatConsoleMode = 'sellium') =>
    mode === 'arconte'
      ? (['chat-console', 'folders', 'arconte'] as const)
      : (['chat-console', 'folders'] as const),
  operators: ['chat-console', 'operators'] as const,
  conversation: (id: string) => ['chat-console', 'conversation', id] as const,
  thread: (id: string) => ['chat-console', 'thread-poll', id] as const,
};

/** The 5 s poll must not start a second copy of a list request already in flight. */
export function shouldPoll(fetchStatus: string | undefined, hidden: boolean): boolean {
  return !hidden && fetchStatus !== 'fetching';
}

/** Inbox refresh cadence (replaces the old `router.refresh()` poll). */
export const POLL_MS = 5_000;

const poll = { refetchInterval: POLL_MS, refetchIntervalInBackground: false } as const;

export type ConversationPages = InfiniteData<ChatConversationPageDto, string | undefined>;

/**
 * Folds a freshly fetched first page into the loaded pages. Its rows lead the
 * first page; rows the old first page had beyond them stay (they may have
 * shifted past the fresh page), and a row that moved up is dropped from the
 * deeper pages so nothing shows twice. Page cursors are kept when more pages
 * are loaded, so "Cargar más" keeps its place.
 */
export function mergeFirstPage(
  data: ConversationPages | undefined,
  fresh: ChatConversationPageDto,
): ConversationPages | undefined {
  if (!data || data.pages.length === 0) return data;
  const [first, ...rest] = data.pages;
  const freshIds = new Set(fresh.conversations.map((c) => c.id));
  const kept = first.conversations.filter((c) => !freshIds.has(c.id));
  const merged: ChatConversationPageDto = {
    ...first,
    conversations: [...fresh.conversations, ...kept],
    nextCursor: rest.length > 0 ? first.nextCursor : fresh.nextCursor,
  };
  const deeper = rest.map((page) => ({
    ...page,
    conversations: page.conversations.filter((c) => !freshIds.has(c.id)),
  }));
  return { ...data, pages: [merged, ...deeper] };
}

/**
 * Keyset pages of the list (`nextCursor`); `search` is the API's own text
 * search. The 5 s poll refreshes only the first page (merged into the loaded
 * ones), so its cost does not grow with "Cargar más" (react-query's own
 * `refetchInterval` would refetch every loaded page).
 */
export function useConversationsQuery(
  view: ChatViewKey,
  search = '',
  options: {
    mode?: ChatConsoleMode;
    filters?: ArconteFilters;
    folder?: string;
    panel?: Record<string, string>;
  } = {},
) {
  const { mode = 'sellium', filters, folder = 'all', panel } = options;
  const term = search.trim();
  const queryClient = useQueryClient();
  const queryKey = chatKeys.conversations(view, term, mode, filters, folder, panel);
  const narrowed = folder !== 'all' || Object.keys(panel ?? {}).length > 0;
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      listConversations({ view, mode, filters, folder, panel, search: term, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // A new view keeps the rows already on screen until its own page arrives.
    placeholderData: keepPreviousData,
  });

  const key = JSON.stringify(queryKey);
  useEffect(() => {
    let stopped = false;
    const timer = setInterval(() => {
      if (!shouldPoll(queryClient.getQueryState(queryKey)?.fetchStatus, document.hidden)) return;
      listConversations({ view, mode, filters, folder, panel, search: term })
        .then((fresh) => {
          if (stopped) return;
          queryClient.setQueryData<ConversationPages>(queryKey, (data) =>
            // A chat can leave a folder or a filter: with one page loaded, the fresh one is the
            // whole list.
            data && narrowed && data.pages.length === 1
              ? { ...data, pages: [fresh] }
              : mergeFirstPage(data, fresh),
          );
        })
        .catch(() => {
          // The next tick tries again; the loaded rows stay.
        });
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // `key` stands for the query key (a new array each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, view, term, key, mode, filters, folder]);

  return query;
}

export function useViewCountsQuery(mode: ChatConsoleMode = 'sellium') {
  return useQuery({ queryKey: chatKeys.counts(mode), queryFn: () => getViewCounts(mode), ...poll });
}

/** Without `list` the counts are of every conversation of the scope. */
export function useFoldersQuery(mode: ChatConsoleMode = 'sellium', enabled = true, list?: ListFilters) {
  return useQuery({
    queryKey: [...chatKeys.folders(mode), folderListQuery(mode, list)],
    queryFn: () => listFolders(mode, list),
    enabled,
    // The previous counts stay until the new ones arrive.
    placeholderData: keepPreviousData,
    ...poll,
  });
}

export function useOperatorsQuery(enabled: boolean) {
  return useQuery({ queryKey: chatKeys.operators, queryFn: listOperators, enabled });
}

/** Lists and counts change with assignment, take/return control and reads. */
export function invalidateConsole(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: chatKeys.all });
}

/** Writes one conversation into every loaded page. Does not refetch the list. */
export function patchConversation(queryClient: QueryClient, conversation: ChatConversationDto) {
  queryClient.setQueryData(chatKeys.conversation(conversation.id), conversation);
  queryClient.setQueriesData<ConversationPages>({ queryKey: ['chat-console', 'conversations'] }, (data) => {
    if (!data?.pages) return data;
    let touched = false;
    const pages = data.pages.map((page) => ({
      ...page,
      conversations: page.conversations.map((row) => {
        if (row.id !== conversation.id) return row;
        touched = true;
        return conversation;
      }),
    }));
    return touched ? { ...data, pages } : data;
  });
}

/** Files one conversation in every loaded page (`null`: "Sin carpeta"). Does not refetch the list. */
export function fileCachedConversation(queryClient: QueryClient, conversationId: string, folderId: string | null) {
  queryClient.setQueriesData<ConversationPages>({ queryKey: ['chat-console', 'conversations'] }, (data) => {
    if (!data?.pages) return data;
    return {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        conversations: page.conversations.map((row) =>
          row.id === conversationId ? { ...row, folderId: folderId ?? undefined } : row,
        ),
      })),
    };
  });
}

function refreshCounts(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: ['chat-console', 'view-counts'] });
}

export function useAssignMutation(
  conversationId: string,
  onAssigned: (conversation: ChatConversationDto) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string | null) => assignConversation(conversationId, userId),
    onMutate: async (userId) => {
      await queryClient.cancelQueries({ queryKey: ['chat-console', 'conversations'] });
      const snapshots = queryClient.getQueriesData<ConversationPages>({
        queryKey: ['chat-console', 'conversations'],
      });
      queryClient.setQueriesData<ConversationPages>({ queryKey: ['chat-console', 'conversations'] }, (data) => {
        if (!data?.pages) return data;
        return {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            conversations: page.conversations.map((row) =>
              row.id === conversationId ? { ...row, assignedUserId: userId ?? undefined } : row,
            ),
          })),
        };
      });
      return { snapshots };
    },
    onError: (_err, _userId, context) => {
      context?.snapshots.forEach(([key, data]) => {
        queryClient.setQueryData(key, data);
      });
    },
    onSuccess: (conversation) => {
      patchConversation(queryClient, conversation);
      onAssigned(conversation);
      void refreshCounts(queryClient);
    },
  });
}

export function useMarkReadMutation(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) => markConversationRead(conversationId, upTo),
    onSuccess: () => void refreshCounts(queryClient),
  });
}

export function useSummarizeMutation(conversationId: string) {
  return useMutation({ mutationFn: () => summarizeConversation(conversationId) });
}

/** Close / reopen / discard answer the updated conversation; the console refetches after. */
export function useConversationActionMutation(
  conversationId: string,
  onConversation: (conversation: ChatConversationDto) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: 'close' | 'reopen' | 'discard') =>
      action === 'close'
        ? closeConversation(conversationId)
        : action === 'reopen'
          ? reopenConversation(conversationId)
          : discardConversation(conversationId),
    onMutate: async (action) => {
      await queryClient.cancelQueries({ queryKey: ['chat-console', 'conversations'] });
      const snapshots = queryClient.getQueriesData<ConversationPages>({
        queryKey: ['chat-console', 'conversations'],
      });
      const fields: Partial<ChatConversationDto> =
        action === 'close'
          ? { isClosed: true }
          : action === 'reopen'
            ? { isClosed: false }
            : { needsHumanIntervention: false };
      queryClient.setQueriesData<ConversationPages>({ queryKey: ['chat-console', 'conversations'] }, (data) => {
        if (!data?.pages) return data;
        return {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            conversations: page.conversations.map((row) =>
              row.id === conversationId ? { ...row, ...fields } : row,
            ),
          })),
        };
      });
      return { snapshots };
    },
    onError: (_err, _action, context) => {
      context?.snapshots.forEach(([key, data]) => {
        queryClient.setQueryData(key, data);
      });
    },
    onSuccess: (conversation) => {
      patchConversation(queryClient, conversation);
      onConversation(conversation);
      void refreshCounts(queryClient);
    },
  });
}

export function useRenameMutation(conversationId: string, onRenamed: (displayName: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (displayName: string) => renameConversation(conversationId, displayName),
    onSuccess: (dto) => {
      onRenamed(dto.displayName);
      void refreshCounts(queryClient);
    },
  });
}

export function useFileMutation(conversationId: string, onFiled: (folderId: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (folderId: string | null) => fileConversation(conversationId, folderId),
    onMutate: async (folderId) => {
      await queryClient.cancelQueries({ queryKey: ['chat-console', 'conversations'] });
      const snapshots = queryClient.getQueriesData<ConversationPages>({
        queryKey: ['chat-console', 'conversations'],
      });
      fileCachedConversation(queryClient, conversationId, folderId);
      return { snapshots };
    },
    onError: (_err, _folderId, context) => {
      context?.snapshots.forEach(([key, data]) => {
        queryClient.setQueryData(key, data);
      });
    },
    onSuccess: (_data, folderId) => {
      onFiled(folderId);
      void queryClient.invalidateQueries({ queryKey: ['chat-console', 'folders'] });
    },
  });
}
