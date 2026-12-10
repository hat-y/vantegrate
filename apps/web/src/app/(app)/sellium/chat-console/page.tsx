/**
 * Sellium Chat Console — literal route `/sellium/chat-console`.
 *
 * Layout provides ChatConsoleShellView; this page is the empty right pane.
 */

import { chatClient } from '@/core/modules/chat/lib/chatClient';
import ChatInboxEmptyPane from '@/core/modules/chat/pages/ChatInboxEmptyPane';

export default async function SelliumChatConsoleRoute() {
  let conversationCount = 0;
  let error: string | null = null;
  try {
    const list = await chatClient.listConversations({ limit: 50 });
    conversationCount = list.conversations.length;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  return (
    <ChatInboxEmptyPane
      conversationCount={conversationCount}
      error={error}
    />
  );
}
