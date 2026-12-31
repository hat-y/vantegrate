'use client';

/**
 * Chat inbox empty pane — right side when no conversation is open. The same in Sellium and in
 * Arconte: a route that did not count the conversations reads the list the console already loads.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { chatKeys } from '@/core/modules/chat/lib/chatConsoleQueries';
import type { ConversationPages } from '@/core/modules/chat/lib/chatConsoleQueries';
import EmptyState from '@/core/components/ui/EmptyState';
import RetryButton from '@/core/modules/chat/components/RetryButton';
import { userMessage } from '@/core/lib/errors/userError';

export default function ChatInboxEmptyPane({
  conversationCount,
  error = null,
}: {
  conversationCount?: number;
  error?: string | null;
}) {
  if (error) {
    return (
      <section className="flex-grow bg-surface rounded-2xl border border-border-subtle shadow-card flex items-center justify-center p-8">
        <div role="alert" className="text-center">
          <p className="text-sm text-status-danger">
            {userMessage(error, 'No se pudieron cargar las conversaciones.')}
          </p>
          <RetryButton />
        </div>
      </section>
    );
  }

  return conversationCount === undefined ? <ListedPane /> : <Pane hasChats={conversationCount > 0} />;
}

function ListedPane() {
  // Only reads the cache: an observer would need a `queryFn` of its own, and `skipToken` in one
  // would break the refresh of the console's list.
  const client = useQueryClient();
  const subscribe = useCallback(
    (changed: () => void) => client.getQueryCache().subscribe(notifyManager.batchCalls(changed)),
    [client],
  );
  const list = useSyncExternalStore(
    subscribe,
    () => client.getQueryData<ConversationPages>(chatKeys.conversations('all', '')),
    () => undefined,
  );
  // Only a list that was read and came back empty says there are no conversations.
  const empty = list?.pages.every((page) => page.conversations.length === 0) ?? false;
  return <Pane hasChats={!empty} />;
}

function Pane({ hasChats }: { hasChats: boolean }) {
  return (
    <section className="flex-grow bg-surface rounded-2xl border border-border-subtle shadow-card flex items-center justify-center p-8 relative overflow-hidden">
      <EmptyState
        title={
          hasChats
            ? 'Elegí una conversación'
            : 'Aún no hay conversaciones activas'
        }
        description={
          hasChats
            ? 'Abrí un chat del listado para leer y responder.'
            : 'Esperando entrada de WhatsApp, Instagram, TikTok, Web o correo. Las conversaciones nuevas aparecen solas en el listado.'
        }
        icon={
          <div className="w-14 h-14 rounded-full bg-surface-alt flex items-center justify-center border border-border-subtle">
            <svg
              className="w-6 h-6 text-primary"
              fill="currentColor"
              viewBox="0 0 24 24"
            >
              <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" />
            </svg>
          </div>
        }
      />
    </section>
  );
}
