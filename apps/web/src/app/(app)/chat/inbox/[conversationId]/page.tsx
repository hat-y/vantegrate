/**
 * Legacy `/chat/inbox/[conversationId]` → canonical Sellium thread URL.
 */

import { redirect } from 'next/navigation';

export default async function ChatThreadRoute({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  redirect(`/sellium/chat-console/${conversationId}`);
}
