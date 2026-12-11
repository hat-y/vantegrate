/**
 * Arconte "Consola" thread — `/arconte/consola/[conversationId]`: the same thread as the Sellium
 * console (reply, Tomar / Devolver, assign, folders).
 */

import ChatConsoleThreadView from '@/core/modules/chat/components/ChatConsoleThreadView';

export default async function ArconteConsoleThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <ChatConsoleThreadView conversationId={conversationId} basePath="/arconte/consola" />;
}
