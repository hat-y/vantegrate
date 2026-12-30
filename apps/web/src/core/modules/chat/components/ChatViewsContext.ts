'use client';

/**
 * Link between the view bar (rendered by the core inbox sidebar) and the
 * server-driven console: the counts come from `GET /api/chat/views/counts`
 * a selection re-queries the list with the view's T61 filters, and search and
 * paging are server-side too. Without a
 * provider the bar keeps counting the loaded conversations.
 */

import { createContext } from 'react';
import type { ChatViewCountsDto } from '@vantegrate/api-types';
import type { ArconteFilters } from '@/core/modules/arconte/lib/console';
import type { ChatViewKey } from './chatConsoleModel';
import type { FolderFilter } from '@/core/modules/chat/lib/conversationFilterMatch';

export interface ChatViewsState {
  counts: ChatViewCountsDto | undefined;
  /** The view in the URL. The sidebar reads this instead of keeping a second copy. */
  view: ChatViewKey;
  select: (key: ChatViewKey) => void;
  /** Text typed in the search box. The API does the search (`search` param). */
  search: string;
  setSearch: (value: string) => void;
  /** Applies the typed search now, without waiting for the pause (a row is being opened). */
  commitSearch: () => void;
  /** The list could not be loaded at all: its numbers are unknown. */
  loadFailed?: boolean;
  /** The view counts could not be loaded. */
  countsFailed?: boolean;
  /** The folder counts of what the list asks for could not be loaded. */
  foldersFailed?: boolean;
  /** More pages exist (`nextCursor`). */
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  loadMore: () => void;
  /** Re-queries the console (the "Refrescar" button). */
  refresh: () => void;
  /**
   * The rows on screen still belong to the previous view. The bar must not
   * hide them while the new page is in flight, or the list flashes empty.
   */
  holdingPrevious: boolean;
  /** The folder the server list is asked for. */
  folder: FolderFilter;
  setFolder: (folder: FolderFilter) => void;
  /** The folder of the rows on screen: the previous one while the next loads. */
  shownFolder: FolderFilter;
  /** The list asked for has not arrived yet. */
  listPending: boolean;
  /** Arconte mode only: the Canal / Estado / Proveedor filters of the server list. */
  arconte?: { filters: ArconteFilters; setFilters: (next: ArconteFilters) => void };
}

export const ChatViewsContext = createContext<ChatViewsState | null>(null);
