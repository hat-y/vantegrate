'use client';

/** react-query hooks of the compact console (data layer, T31). */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { ChatConversationDto } from '@vantegrate/api-types';
import type { ChatViewKey } from '@/custom/components/chat/chatConsoleModel';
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
  conversations: (view: ChatViewKey, search: string) =>
    ['chat-console', 'conversations', view, search] as const,
  counts: ['chat-console', 'view-counts'] as const,
  folders: ['chat-console', 'folders'] as const,
  operators: ['chat-console', 'operators'] as const,
};

/** Inbox refresh cadence (replaces the old `router.refresh()` poll). */
export const POLL_MS = 5_000;

const poll = { refetchInterval: POLL_MS, refetchIntervalInBackground: false } as const;

/** Keyset pages of the list (`nextCursor`); `search` is the API's own text search. */
export function useConversationsQuery(view: ChatViewKey, search = '') {
  const term = search.trim();
  return useInfiniteQuery({
    queryKey: chatKeys.conversations(view, term),
    queryFn: ({ pageParam }) => listConversations({ view, search: term, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    ...poll,
  });
}

export function useViewCountsQuery() {
  return useQuery({ queryKey: chatKeys.counts, queryFn: getViewCounts, ...poll });
}

export function useFoldersQuery() {
  return useQuery({ queryKey: chatKeys.folders, queryFn: listFolders, ...poll });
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
