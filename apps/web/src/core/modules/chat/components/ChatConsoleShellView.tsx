/**
 * ChatConsoleShellView — frame of the compact console: the list side loads its
 * own data on the client (ChatConsoleInbox, react-query over the BFF) and stays
 * mounted while a conversation is opened, so scroll, filters and the view bar
 * survive navigation.
 */

import type { ReactNode } from 'react';
import AgentPersonalityControl from './AgentPersonalityControl';
import ChatConsoleInbox from './ChatConsoleInbox';
import ChatConsoleLayout from './ChatConsoleLayout';

export default function ChatConsoleShellView({
  children,
  userKey,
}: {
  children: ReactNode;
  userKey?: string;
}) {
  return (
    <ChatConsoleLayout
      userKey={userKey}
      sidebar={<ChatConsoleInbox headerActions={<AgentPersonalityControl />} />}
    >
      {children}
    </ChatConsoleLayout>
  );
}
