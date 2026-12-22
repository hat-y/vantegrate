/**
 * Sellium Chat Console — literal route `/sellium/chat-console`.
 *
 * Layout provides ChatConsoleShellView; this page is the empty right pane.
 */

import { chatClient } from '@/core/modules/chat/lib/chatClient';
import ChatInboxEmptyPane from '@/core/modules/chat/pages/ChatInboxEmptyPane';
import { LoadError } from '@/core/components/errors/ErrorScreen';
import { userMessage } from '@/core/lib/errors/userError';

export default async function SelliumChatConsoleRoute() {
  let conversationCount: number;
  try {
    const list = await chatClient.listConversations({ limit: 50 });
    conversationCount = list.conversations.length;
  } catch (err) {
    return <LoadError message={userMessage(err, 'No se pudieron cargar las conversaciones.')} />;
  }

  return <ChatInboxEmptyPane conversationCount={conversationCount} />;
}
