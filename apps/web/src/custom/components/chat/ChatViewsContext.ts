'use client';

/**
 * Link between the view bar (rendered by the core inbox sidebar) and the
 * server-driven console: the counts come from `GET /api/chat/views/counts`
 * and a selection re-queries the list with the view's T61 filters. Without a
 * provider the bar keeps counting the loaded conversations.
 */

import { createContext } from 'react';
import type { ChatViewCountsDto } from '@vantegrate/api-types';
import type { ChatViewKey } from './chatConsoleModel';

export interface ChatViewsState {
  counts: ChatViewCountsDto | undefined;
  select: (key: ChatViewKey) => void;
}

export const ChatViewsContext = createContext<ChatViewsState | null>(null);
