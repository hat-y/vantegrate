'use client';

/**
 * ChatConsoleInbox — the console's list side, wired to the Rust chat API
 * through the BFF with react-query: the list of the selected view (T61
 * filters), the view bar counts, and the folders (T62, as `GET /api/chat/folders`
 * exposes them). It hands the result to the core inbox sidebar, which keeps the
 * folder rail, drag and drop and rendering. Search (debounced) and "Cargar más"
 * paging go to the API.
 *
 * The selected view is the URL (`?view=`). Todas omits the param. The previous
 * page stays mounted until the new view's first page arrives.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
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
import {
  listFilterFromSearch,
  listFilterParams,
  viewFromSearch,
  writeListFilter,
  type ChatViewKey,
  type ConsoleListFilter,
} from './chatConsoleModel';

/** Pause after the last keystroke before the API is asked. */
export const SEARCH_DEBOUNCE_MS = 300;

export default function ChatConsoleInbox({ headerActions }: { headerActions?: ReactNode }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchText = searchParams.toString();
  const view = viewFromSearch(searchText);
  const listFilter = useMemo(() => listFilterFromSearch(searchText), [searchText]);
  const select = useCallback(
    (key: ChatViewKey) => {
      const next = new URLSearchParams(searchParams.toString());
      if (key === 'all') next.delete('view');
      else next.set('view', key);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  const setListFilter = useCallback(
    (filter: ConsoleListFilter) => {
      const next = new URLSearchParams(searchParams.toString());
      writeListFilter(next, filter);
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setTerm(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [search]);
  // A search looks in every conversation: the view filters do not apply to it.
  const list = useConversationsQuery(term ? 'all' : view, term, listFilterParams(listFilter));
  const counts = useViewCountsQuery();
  const folders = useFoldersQuery();

  const conversations = useMemo(
    () =>
      (list.data?.pages ?? [])
        .flatMap((page) => page.conversations)
        .map((c) =>
          toConsoleConversation(c, {
            assignedToMe: view === 'mine' && !term && !list.isPlaceholderData,
          }),
        ),
    [list.data, list.isPlaceholderData, view, term],
  );
  const folderList = useMemo(
    () => (folders.data?.folders ?? []).map((f) => toConsoleFolder(f, '')),
    [folders.data],
  );
  const state = useMemo(
    () => ({
      view,
      listFilter,
      setListFilter,
      counts: counts.data,
      select,
      search,
      setSearch,
      hasMore: list.hasNextPage,
      loadingMore: list.isFetchingNextPage,
      loadMoreFailed: list.isFetchNextPageError,
      loadMore: () => void list.fetchNextPage(),
      pending: list.isPending,
      failed: list.isError && !list.isFetchNextPageError && !list.isPlaceholderData,
      refresh: () => void invalidateConsole(queryClient),
    }),
    [view, listFilter, setListFilter, counts.data, select, search, list, queryClient],
  );

  return (
    <ChatViewsContext.Provider value={state}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-h-0 min-w-0 flex-1">
          <ChatInboxSidebar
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
