/**
 * Sellium Chat Console thread — `/sellium/chat-console/[conversationId]`.
 *
 * Layout keeps the inbox sidebar mounted; this page is the thread pane + details drawer.
 */

import ChatConsoleThreadView from '@/core/modules/chat/components/ChatConsoleThreadView';

export default async function SelliumChatThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <ChatConsoleThreadView conversationId={conversationId} />;
}
