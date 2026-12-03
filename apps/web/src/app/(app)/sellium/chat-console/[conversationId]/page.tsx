/**
 * Sellium Chat Console thread — `/sellium/chat-console/[conversationId]`.
 *
 * Layout keeps the inbox sidebar mounted; this page is the thread pane.
 */

import ChatThreadPane from '@/custom/pages/chat/ChatThreadPane';

export default async function SelliumChatThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <ChatThreadPane conversationId={conversationId} />;
}
