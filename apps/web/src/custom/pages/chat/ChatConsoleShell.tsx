/**
 * ChatConsoleShell — persistent master-detail chrome for Chat Console.
 *
 * Lives in the sellium/chat-console layout so the inbox sidebar (filters,
 * folder rail, list scroll) stays mounted when opening a conversation.
 */

import type { ReactNode } from 'react';
import { chatClient, type Conversation } from '@/custom/lib/chatClient';
import ChatInboxSidebar from '@/core/components/chat/ChatInboxSidebar';
import AgentPersonalityControl from '@/custom/components/chat/AgentPersonalityControl';
import ChatConsoleFrame from '@/custom/pages/chat/ChatConsoleFrame';

export default async function ChatConsoleShell({
  children,
}: {
  children: ReactNode;
}) {
  let conversations: Conversation[] = [];
  let foldersResult: Awaited<ReturnType<typeof chatClient.listFolders>> = {
    folders: [],
    unfiledCount: 0,
  };

  try {
    const [listResult, folders] = await Promise.all([
      chatClient.listConversations({ limit: 50 }),
      chatClient.listFolders().catch(() => ({ folders: [], unfiledCount: 0 })),
    ]);
    conversations = listResult.conversations;
    foldersResult = folders;
  } catch {
    conversations = [];
  }

  return (
    <ChatConsoleFrame
      sidebar={
        <ChatInboxSidebar
          conversations={conversations}
          folders={foldersResult.folders}
          unfiledCount={foldersResult.unfiledCount ?? 0}
          headerActions={<AgentPersonalityControl />}
        />
      }
    >
      {children}
    </ChatConsoleFrame>
  );
}
