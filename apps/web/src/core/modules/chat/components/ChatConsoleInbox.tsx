'use client';

/**
 * ChatConsoleInbox — the console's list side, wired to the Rust chat API
 * through the BFF with react-query: the list of the selected view (T61
 * filters), the view bar counts, and the folders (T62, as `GET /api/chat/folders`
 * exposes them). It hands the result to the core inbox sidebar, which keeps the
 * folder rail, drag and drop and rendering. Search (debounced) and "Cargar más"
 * paging go to the API.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import ChatInboxSidebar from '@/core/modules/chat/components/ChatInboxSidebar';
import {
  invalidateConsole,
  useConversationsQuery,
  useFoldersQuery,
  useViewCountsQuery,
} from '@/core/modules/chat/lib/chatConsoleQueries';
import {
  toConsoleConversation,
  toConsoleFolder,
} from '@/core/modules/chat/lib/consoleConversation';
import { ChatViewsContext } from './ChatViewsContext';
import { type ChatViewKey } from './chatConsoleModel';

const VIEW_KEYS: readonly string[] = [
  'all',
  'open',
  'needs',
  'agent',
  'mine',
  'unassigned',
  'team',
  'unread',
  'closed',
];

/** Pause after the last keystroke before the API is asked. */
export const SEARCH_DEBOUNCE_MS = 300;

export default function ChatConsoleInbox({ headerActions }: { headerActions?: ReactNode }) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<ChatViewKey>('all');
  // Deep link from the Sellium Panel: `/sellium/chat-console?view=<key>` opens that view.
  // Read after mount (not during render) so the server render and hydration agree.
  const [deepLinked, setDeepLinked] = useState<ChatViewKey | null>(null);
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('view');
    if (wanted && wanted !== 'all' && VIEW_KEYS.includes(wanted)) {
      /* eslint-disable react-hooks/set-state-in-effect -- one-shot read of the URL on mount */
      setView(wanted as ChatViewKey);
      setDeepLinked(wanted as ChatViewKey);
      /* eslint-enable react-hooks/set-state-in-effect */
    }
  }, []);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setTerm(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [search]);
  // A search looks in every conversation: the view filters do not apply to it.
  const list = useConversationsQuery(term ? 'all' : view, term);
  const counts = useViewCountsQuery();
  const folders = useFoldersQuery();

  const conversations = useMemo(
    () =>
      (list.data?.pages ?? [])
        .flatMap((page) => page.conversations)
        .map((c) => toConsoleConversation(c, { assignedToMe: view === 'mine' && !term })),
    [list.data, view, term],
  );
  const folderList = useMemo(
    () => (folders.data?.folders ?? []).map((f) => toConsoleFolder(f, '')),
    [folders.data],
  );
  const state = useMemo(
    () => ({
      counts: counts.data,
      select: setView,
      search,
      setSearch,
      hasMore: list.hasNextPage,
      loadingMore: list.isFetchingNextPage,
      loadMoreFailed: list.isFetchNextPageError,
      loadMore: () => void list.fetchNextPage(),
      refresh: () => void invalidateConsole(queryClient),
    }),
    [counts.data, search, list, queryClient],
  );

  const problem = list.isError && !list.isFetchNextPageError
    ? 'No se pudo cargar la lista de conversaciones.'
    : list.isPending
      ? 'Cargando conversaciones…'
      : null;

  return (
    <ChatViewsContext.Provider value={state}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {problem ? (
          <p
            role={list.isError ? 'alert' : 'status'}
            className={`px-3 py-1 text-xs ${list.isError ? 'text-status-danger' : 'text-text-muted'}`}
          >
            {problem}
          </p>
        ) : null}
        <div className="min-h-0 min-w-0 flex-1">
          <ChatInboxSidebar
            key={deepLinked ?? 'default'}
            initialView={deepLinked ?? 'all'}
            conversations={conversations}
            folders={folderList}
            unfiledCount={folders.data?.unfiledCount ?? 0}
            headerActions={headerActions}
          />
        </div>
      </div>
    </ChatViewsContext.Provider>
  );
}
