'use client';

/**
 * Which face of the console the components below are on (L19): Sellium or Arconte. The shell view
 * provides it; the view bar, the list rows, the thread header and the thread read it (counts,
 * views, chips, cards, where "back to the list" goes). Without a provider the console is Sellium.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { CONSOLE_BASE_PATH, type ChatConsoleMode } from './chatConsoleModel';

export interface ChatConsoleModeValue {
  mode: ChatConsoleMode;
  /** The list URL of the mode; a conversation is `<basePath>/<id>`. */
  basePath: string;
}

const SELLIUM: ChatConsoleModeValue = { mode: 'sellium', basePath: CONSOLE_BASE_PATH.sellium };

const ChatConsoleModeContext = createContext<ChatConsoleModeValue>(SELLIUM);

export function ChatConsoleModeProvider({ mode, children }: { mode: ChatConsoleMode; children: ReactNode }) {
  const value = useMemo(() => ({ mode, basePath: CONSOLE_BASE_PATH[mode] }), [mode]);
  return <ChatConsoleModeContext.Provider value={value}>{children}</ChatConsoleModeContext.Provider>;
}

export function useChatConsoleMode(): ChatConsoleModeValue {
  return useContext(ChatConsoleModeContext);
}
