/**
 * Legacy ChatThreadPage — redirects to canonical Sellium URL.
 * Kept so old imports / deep links resolve without duplicating the pane.
 */

import { redirect } from 'next/navigation';

interface PageProps {
  params: Promise<{
    conversationId: string;
  }>;
}

export default async function ChatThreadPage({ params }: PageProps) {
  const { conversationId } = await params;
  redirect(`/sellium/chat-console/${conversationId}`);
}
