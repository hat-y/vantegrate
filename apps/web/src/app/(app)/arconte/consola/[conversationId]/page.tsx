/**
 * Arconte "Consola" thread — `/arconte/consola/[conversationId]`: the same thread component as the
 * Sellium console (reply, Tomar / Devolver, assign, folders), in Arconte mode (document cards).
 */

import ChatConsoleThreadView from '@/core/modules/chat/components/ChatConsoleThreadView';

export default async function ArconteConsoleThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <ChatConsoleThreadView conversationId={conversationId} mode="arconte" />;
}
