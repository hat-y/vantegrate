/**
 * ChatConsoleShellView — server side of the compact console: loads the inbox
 * and the folders once and hands them to the client frame. Lives in the
 * sellium/chat-console layout so list scroll, filters and the view bar stay
 * mounted while a conversation is opened.
 */

import type { ReactNode } from 'react';
import { chatClient, type Conversation } from '@/custom/lib/chatClient';
import ChatInboxSidebar from '@/core/components/chat/ChatInboxSidebar';
import AgentPersonalityControl from './AgentPersonalityControl';
import ChatConsoleLayout from './ChatConsoleLayout';

export default async function ChatConsoleShellView({
  children,
  userKey,
}: {
  children: ReactNode;
  userKey?: string;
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
    <ChatConsoleLayout
      userKey={userKey}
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
    </ChatConsoleLayout>
  );
}
