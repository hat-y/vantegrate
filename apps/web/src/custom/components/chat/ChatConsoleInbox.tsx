'use client';

/**
 * ChatConsoleInbox — the console's list side, wired to the Rust chat API
 * through the BFF with react-query: the list of the selected view (T61
 * filters), the view bar counts, and the folders (T62, as `GET /api/chat/folders`
 * exposes them). It hands the result to the core inbox sidebar, which keeps the
 * folder rail, drag and drop, search and rendering.
 */

import { useMemo, useState, type ReactNode } from 'react';
import ChatInboxSidebar from '@/core/components/chat/ChatInboxSidebar';
import {
  useConversationsQuery,
  useFoldersQuery,
  useViewCountsQuery,
} from '@/custom/lib/chat/chatConsoleQueries';
import {
  toConsoleConversation,
  toConsoleFolder,
} from '@/custom/lib/chat/consoleConversation';
import { ChatViewsContext } from './ChatViewsContext';
import type { ChatViewKey } from './chatConsoleModel';

export default function ChatConsoleInbox({ headerActions }: { headerActions?: ReactNode }) {
  const [view, setView] = useState<ChatViewKey>('all');
  const list = useConversationsQuery(view);
  const counts = useViewCountsQuery();
  const folders = useFoldersQuery();

  const conversations = useMemo(
    () =>
      (list.data?.conversations ?? []).map((c) =>
        toConsoleConversation(c, { assignedToMe: view === 'mine' }),
      ),
    [list.data, view],
  );
  const folderList = useMemo(
    () => (folders.data?.folders ?? []).map((f) => toConsoleFolder(f, '')),
    [folders.data],
  );
  // `GET /api/chat/folders` has no unfiled total (only the admin list does):
  // count the loaded conversations that are in no folder.
  const unfiled = useMemo(
    () => conversations.filter((c) => c.folderId == null).length,
    [conversations],
  );
  const state = useMemo(() => ({ counts: counts.data, select: setView }), [counts.data]);

  const problem = list.isError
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
            conversations={conversations}
            folders={folderList}
            unfiledCount={unfiled}
            headerActions={headerActions}
          />
        </div>
      </div>
    </ChatViewsContext.Provider>
  );
}
