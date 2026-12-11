'use client';

/**
 * Which list the components below are on. Sellium and Arconte share this console; `basePath` is
 * the app that is showing it (`/sellium/chat-console` or `/arconte/consola`). Without a provider
 * the console is Sellium.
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

export function ChatConsoleModeProvider({
  mode,
  basePath,
  children,
}: {
  mode: ChatConsoleMode;
  /** Overrides the list URL. Arconte mounts this same console under `/arconte/consola`. */
  basePath?: string;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ mode, basePath: basePath ?? CONSOLE_BASE_PATH[mode] }),
    [mode, basePath],
  );
  return <ChatConsoleModeContext.Provider value={value}>{children}</ChatConsoleModeContext.Provider>;
}

export function useChatConsoleMode(): ChatConsoleModeValue {
  return useContext(ChatConsoleModeContext);
}
