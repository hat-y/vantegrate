import ChatConsoleThreadView from '@/core/modules/chat/components/ChatConsoleThreadView';

export default async function ArconteChatThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return (
    <ChatConsoleThreadView
      conversationId={conversationId}
      basePath="/arconte/chat-console"
    />
  );
}
