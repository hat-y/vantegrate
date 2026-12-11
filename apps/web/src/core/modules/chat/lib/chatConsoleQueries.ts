'use client';

/** react-query hooks of the compact console (data layer, T31). */

import { useEffect } from 'react';
import {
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
  conversations: (view: ChatViewKey, search: string, mode: ChatConsoleMode = 'sellium', filters?: ArconteFilters) =>
    mode === 'arconte'
      ? (['chat-console', 'conversations', view, search, 'arconte', filters ?? null] as const)
      : (['chat-console', 'conversations', view, search] as const),
  counts: (mode: ChatConsoleMode = 'sellium') =>
    mode === 'arconte'
      ? (['chat-console', 'view-counts', 'arconte'] as const)
      : (['chat-console', 'view-counts'] as const),
  folders: (mode: ChatConsoleMode = 'sellium') =>
    mode === 'arconte'
      ? (['chat-console', 'folders', 'arconte'] as const)
      : (['chat-console', 'folders'] as const),
  operators: ['chat-console', 'operators'] as const,
};

/** Inbox refresh cadence (replaces the old `router.refresh()` poll). */
export const POLL_MS = 5_000;

const poll = { refetchInterval: POLL_MS, refetchIntervalInBackground: false } as const;

type ConversationPages = InfiniteData<ChatConversationPageDto, string | undefined>;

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
  options: { mode?: ChatConsoleMode; filters?: ArconteFilters } = {},
) {
  const { mode = 'sellium', filters } = options;
  const term = search.trim();
  const queryClient = useQueryClient();
  const queryKey = chatKeys.conversations(view, term, mode, filters);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => listConversations({ view, mode, filters, search: term, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const key = JSON.stringify(queryKey);
  useEffect(() => {
    let stopped = false;
    const timer = setInterval(() => {
      if (document.hidden) return;
      listConversations({ view, mode, filters, search: term })
        .then((fresh) => {
          if (stopped) return;
          queryClient.setQueryData<ConversationPages>(queryKey, (data) => mergeFirstPage(data, fresh));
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
  }, [queryClient, view, term, key, mode, filters]);

  return query;
}

export function useViewCountsQuery(mode: ChatConsoleMode = 'sellium') {
  return useQuery({ queryKey: chatKeys.counts(mode), queryFn: () => getViewCounts(mode), ...poll });
}

export function useFoldersQuery(mode: ChatConsoleMode = 'sellium', enabled = true) {
  return useQuery({
    queryKey: chatKeys.folders(mode),
    queryFn: () => listFolders(mode),
    enabled,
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

export function useAssignMutation(
  conversationId: string,
  onAssigned: (conversation: ChatConversationDto) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string | null) => assignConversation(conversationId, userId),
    onSuccess: (conversation) => {
      onAssigned(conversation);
      void invalidateConsole(queryClient);
    },
  });
}

export function useMarkReadMutation(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) => markConversationRead(conversationId, upTo),
    onSuccess: () => void invalidateConsole(queryClient),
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
    onSuccess: (conversation) => {
      onConversation(conversation);
      void invalidateConsole(queryClient);
    },
  });
}

export function useRenameMutation(conversationId: string, onRenamed: (displayName: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (displayName: string) => renameConversation(conversationId, displayName),
    onSuccess: (dto) => {
      onRenamed(dto.displayName);
      void invalidateConsole(queryClient);
    },
  });
}

export function useFileMutation(conversationId: string, onFiled: (folderId: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (folderId: string | null) => fileConversation(conversationId, folderId),
    onSuccess: (_data, folderId) => {
      onFiled(folderId);
      void invalidateConsole(queryClient);
    },
  });
}
