/**
 * ChatConsoleShellView — frame of the compact console: the list side loads its
 * own data on the client (ChatConsoleInbox, react-query over the BFF) and stays
 * mounted while a conversation is opened, so scroll, filters and the view bar
 * survive navigation. `mode="arconte"` is the Arconte "Consola" tab (L19): the
 * same console limited to the conversations with documents.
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
}: {
  children: ReactNode;
  userKey?: string;
  mode?: ChatConsoleMode;
}) {
  return (
    <ChatConsoleModeProvider mode={mode}>
      <ChatConsoleLayout
        userKey={userKey}
        sidebar={
          <ChatConsoleInbox
            mode={mode}
            headerActions={mode === 'sellium' ? <AgentPersonalityControl /> : undefined}
          />
        }
      >
        {children}
      </ChatConsoleLayout>
    </ChatConsoleModeProvider>
  );
}
