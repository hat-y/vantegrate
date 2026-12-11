'use client';

import { useQuery } from '@tanstack/react-query';
import { arconteConsole } from './client';
import { demoDocuments } from './demoConsole';

const POLL_MS = 5000;

/** The Arconte documents of a conversation (the cards of a thread), polled while the thread is open. */
export function useConversationDocuments(conversationId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['arconte-console-documents', conversationId],
    queryFn: () => demoDocuments(conversationId) ?? arconteConsole.documents(conversationId),
    enabled,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });
}
