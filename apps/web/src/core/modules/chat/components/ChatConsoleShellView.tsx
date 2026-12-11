/**
 * ChatConsoleShellView — frame of the compact console: the list side loads its
 * own data on the client (ChatConsoleInbox, react-query over the BFF) and stays
 * mounted while a conversation is opened, so scroll, filters and the view bar
 * survive navigation. Arconte's Consola is this same shell: pass `basePath`
 * `/arconte/consola` so a conversation stays in Arconte.
 */

import type { ReactNode } from 'react';
import AgentPersonalityControl from './AgentPersonalityControl';
import { ChatConsoleModeProvider } from './ChatConsoleMode';
import ChatConsoleInbox from './ChatConsoleInbox';
import ChatConsoleLayout from './ChatConsoleLayout';
import type { ChatConsoleMode } from './chatConsoleModel';

export default function ChatConsoleShellView({
  children,
  userKey,
  mode = 'sellium',
  basePath,
}: {
  children: ReactNode;
  userKey?: string;
  mode?: ChatConsoleMode;
  /** List URL when this shell is mounted outside Sellium. */
  basePath?: string;
}) {
  return (
    <ChatConsoleModeProvider mode={mode} basePath={basePath}>
      <ChatConsoleLayout
        userKey={userKey}
        sidebar={
          <ChatConsoleInbox
            mode={mode}
            basePath={basePath}
            headerActions={mode === 'sellium' ? <AgentPersonalityControl /> : undefined}
          />
        }
      >
        {children}
      </ChatConsoleLayout>
    </ChatConsoleModeProvider>
  );
}
