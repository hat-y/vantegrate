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
import type { ChatViewKey } from '@/core/modules/chat/components/chatConsoleModel';
import {
  assignConversation,
  getViewCounts,
  listConversations,
  listFolders,
  listOperators,
  markConversationRead,
  summarizeConversation,
} from './chatApi';

export const chatKeys = {
  all: ['chat-console'] as const,
  conversations: (view: ChatViewKey, search: string, filterKey: string) =>
    ['chat-console', 'conversations', view, search, filterKey] as const,
  counts: ['chat-console', 'view-counts'] as const,
  folders: ['chat-console', 'folders'] as const,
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
  filter: Record<string, string> = {},
) {
  const term = search.trim();
  const queryClient = useQueryClient();
  const filterKey = Object.keys(filter)
    .sort()
    .map((key) => `${key}=${filter[key]}`)
    .join('&');
  const queryKey = chatKeys.conversations(view, term, filterKey);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      listConversations({ view, search: term, filter, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // The previous view stays on screen until this key has its own page.
    placeholderData: keepPreviousData,
  });

  const key = queryKey.join('|');
  useEffect(() => {
    let tick = new AbortController();
    const timer = setInterval(() => {
      if (document.hidden) return;
      tick.abort();
      tick = new AbortController();
      const signal = tick.signal;
      listConversations({ view, search: term, filter, signal })
        .then((fresh) => {
          if (signal.aborted) return;
          queryClient.setQueryData<ConversationPages>(queryKey, (data) => mergeFirstPage(data, fresh));
        })
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === 'AbortError') return;
          // The next tick tries again; the loaded rows stay.
        });
    }, POLL_MS);
    return () => {
      tick.abort();
      clearInterval(timer);
    };
    // `key` stands for the query key (a new array each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, view, term, filterKey, key]);

  return query;
}

export function useViewCountsQuery() {
  return useQuery({ queryKey: chatKeys.counts, queryFn: getViewCounts, ...poll });
}

export function useFoldersQuery(enabled = true) {
  return useQuery({ queryKey: chatKeys.folders, queryFn: listFolders, enabled, ...poll });
}

export function useOperatorsQuery(enabled: boolean) {
  return useQuery({ queryKey: chatKeys.operators, queryFn: listOperators, enabled });
}

/** Lists and counts change with assignment, take/return control and reads. */
export function invalidateInbox(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['chat-console', 'conversations'] }),
    queryClient.invalidateQueries({ queryKey: chatKeys.counts }),
  ]);
}

/** Manual refresh: the list, the counts and the folders. Operators stay cached. */
export function invalidateConsole(queryClient: QueryClient) {
  return Promise.all([
    invalidateInbox(queryClient),
    queryClient.invalidateQueries({ queryKey: chatKeys.folders }),
  ]);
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
      void invalidateInbox(queryClient);
    },
  });
}

export function useMarkReadMutation(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) => markConversationRead(conversationId, upTo),
    onSuccess: () => void invalidateInbox(queryClient),
  });
}

export function useSummarizeMutation(conversationId: string) {
  return useMutation({ mutationFn: () => summarizeConversation(conversationId) });
}
