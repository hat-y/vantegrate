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
import type { ChatViewKey, ConsoleListFilter } from './chatConsoleModel';

export interface ChatViewsState {
  /** The view in the URL (`?view=`). Todas is the bare path. */
  view: ChatViewKey;
  counts: ChatViewCountsDto | undefined;
  select: (key: ChatViewKey) => void;
  /**
   * Channel, folder, flags, name and phone. They are query params of the list,
   * so they apply to the whole table and not only the loaded page.
   */
  listFilter: ConsoleListFilter;
  setListFilter: (next: ConsoleListFilter) => void;
  /** Text typed in the search box. The API does the search (`search` param). */
  search: string;
  setSearch: (value: string) => void;
  /** More pages exist (`nextCursor`). */
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  loadMore: () => void;
  /** First load, with no page to show yet. */
  pending: boolean;
  /** The list request failed and there is nothing newer to show. */
  failed: boolean;
  /** Re-queries the console (the "Refrescar" button). */
  refresh: () => void;
}

export const ChatViewsContext = createContext<ChatViewsState | null>(null);
