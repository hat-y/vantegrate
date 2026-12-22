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
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { CONSOLE_VIEW_NAMES, NO_FILTERS, type ArconteFilters } from '@/core/modules/arconte/lib/console';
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
import { ChatConsoleModeProvider } from './ChatConsoleMode';
import { ChatViewsContext } from './ChatViewsContext';
import { type ChatConsoleMode, type ChatViewKey } from './chatConsoleModel';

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

function viewFromParam(value: string | null, arconte: boolean): ChatViewKey {
  const known = arconte ? CONSOLE_VIEW_NAMES : VIEW_KEYS;
  if (value && known.includes(value)) return value as ChatViewKey;
  return 'all';
}

/** Pause after the last keystroke before the API is asked. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * `mode="arconte"` is the Arconte face of the console (L19): the list calls use `scope=arconte`,
 * the bar shows the Arconte views with their counts, the Canal / Estado / Proveedor filters go to
 * the server, and rows carry the document chip.
 */
export default function ChatConsoleInbox({
  headerActions,
  mode = 'sellium',
  basePath,
}: {
  headerActions?: ReactNode;
  mode?: ChatConsoleMode;
  /** List URL when this inbox is the Arconte tab of the same console. */
  basePath?: string;
}) {
  const arconte = mode === 'arconte';
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const urlView = viewFromParam(params.get('view'), arconte);
  const urlQuery = params.get('q') ?? '';
  const urlKey = `${urlView}|${urlQuery}`;
  const [seenUrl, setSeenUrl] = useState(urlKey);
  const [view, setView] = useState<ChatViewKey>(urlView);
  const [search, setSearch] = useState(urlQuery);
  const [term, setTerm] = useState(urlQuery.trim());
  // The URL is the source. A new `?view=` or `?q=` (panel link, back button) replaces the draft.
  if (seenUrl !== urlKey) {
    setSeenUrl(urlKey);
    setView(urlView);
    setSearch(urlQuery);
    setTerm(urlQuery.trim());
  }

  function writeQuery(patch: { view?: string | null; q?: string | null }) {
    const next = new URLSearchParams(params.toString());
    if ('view' in patch) {
      if (!patch.view || patch.view === 'all') next.delete('view');
      else next.set('view', patch.view);
    }
    if ('q' in patch) {
      if (!patch.q) next.delete('q');
      else next.set('q', patch.q);
    }
    const qs = next.toString();
    if (qs === params.toString()) return;
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  function selectView(key: ChatViewKey) {
    setView(key);
    writeQuery({ view: key });
  }

  useEffect(() => {
    const t = window.setTimeout(() => {
      const trimmed = search.trim();
      setTerm(trimmed);
      writeQuery({ q: trimmed || null });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // writeQuery closes over the latest params; the timer only re-arms when the box changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  // Arconte filters: typed values go out after the person stops typing.
  const [typedFilters, setTypedFilters] = useState<ArconteFilters>(NO_FILTERS);
  const [filters, setFilters] = useState<ArconteFilters>(NO_FILTERS);
  useEffect(() => {
    const t = window.setTimeout(() => setFilters(typedFilters), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [typedFilters]);
  // A search looks in every conversation: the view filters do not apply to it.
  const list = useConversationsQuery(term ? 'all' : view, term, { mode, filters: arconte ? filters : undefined });
  const counts = useViewCountsQuery(mode);
  const folders = useFoldersQuery(mode);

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
  const loadFailed = list.isError && !list.data;
  const state = useMemo(
    () => ({
      loadFailed,
      countsFailed: counts.isError && !counts.data,
      counts: counts.data,
      view,
      select: selectView,
      search,
      setSearch,
      hasMore: list.hasNextPage,
      loadingMore: list.isFetchingNextPage,
      loadMoreFailed: list.isFetchNextPageError,
      loadMore: () => void list.fetchNextPage(),
      refresh: () => void invalidateConsole(queryClient),
      holdingPrevious: list.isPlaceholderData,
      arconte: arconte ? { filters: typedFilters, setFilters: setTypedFilters } : undefined,
    }),
    [loadFailed, counts.isError, counts.data, view, search, list, queryClient, arconte, typedFilters],
  );

  const problem = list.isError && !list.isFetchNextPageError
    ? 'No se pudo cargar la lista de conversaciones.'
    : list.isPending && !list.isPlaceholderData
      ? 'Cargando conversaciones…'
      : null;
  // The pending line is for the screen reader. It does not take a row, so the list does not jump.

  return (
    <ChatConsoleModeProvider mode={mode} basePath={basePath}>
    <ChatViewsContext.Provider value={state}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {folders.isError && !folders.data && !loadFailed ? (
          <p role="alert" className="px-3 py-1 text-xs text-status-danger">
            No se pudieron cargar las carpetas.{' '}
            <button type="button" className="font-semibold underline" onClick={() => void folders.refetch()}>
              Reintentar
            </button>
          </p>
        ) : null}
        {problem && !loadFailed ? (
          <p
            role={list.isError ? 'alert' : 'status'}
            className={
              list.isError
                ? 'px-3 py-1 text-xs text-status-danger'
                : 'sr-only'
            }
          >
            {problem}
          </p>
        ) : null}
        <div className="min-h-0 min-w-0 flex-1">
          <ChatInboxSidebar
            initialView={view}
            conversations={conversations}
            folders={folderList}
            unfiledCount={folders.data?.unfiledCount ?? 0}
            headerActions={headerActions}
          />
        </div>
      </div>
    </ChatViewsContext.Provider>
    </ChatConsoleModeProvider>
  );
}
