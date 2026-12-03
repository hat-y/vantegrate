/**
 * Chat thread pane — right side of Chat Console for one conversation.
 * Sidebar chrome lives in ChatConsoleShell (layout).
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { chatClient, type Message, type Conversation } from '@/custom/lib/chatClient';
import {
  getInitials,
  getContactDisplay,
  extractPhoneFromMessages,
} from '@/custom/lib/format';
import ChatConversationBody from '@/custom/components/chat/ChatConversationBody';

const INBOX_HREF = '/sellium/chat-console';

interface ChatThreadPaneProps {
  conversationId: string;
}

export default async function ChatThreadPane({
  conversationId,
}: ChatThreadPaneProps) {
  let conversation: Conversation | null = null;
  let messages: Message[] = [];
  let error: string | null = null;

  try {
    const [threadResult, listResult] = await Promise.all([
      chatClient.listMessages(conversationId, { limit: 100 }),
      chatClient.listConversations({ limit: 50 }),
    ]);
    messages = threadResult.messages;
    conversation =
      listResult.conversations.find((c) => c.id === conversationId) ?? null;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  if (!conversation && !error) {
    notFound();
  }

  const contact = conversation
    ? getContactDisplay(conversation)
    : { title: 'Sin nombre', subtitle: '' };
  const label = contact.title;
  let subtitle = contact.subtitle || null;

  if (!subtitle && messages.length > 0) {
    const extracted = extractPhoneFromMessages(messages);
    if (extracted) {
      subtitle = extracted;
    }
  }

  return (
    <section className="flex-1 bg-surface rounded-2xl border border-border-subtle shadow-card flex flex-col overflow-hidden">
      {error ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-14 h-14 rounded-full bg-red-50 flex items-center justify-center mb-4">
            <svg
              className="w-7 h-7 text-red-500"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-900 mb-1">
            No se pudo cargar la conversación
          </h2>
          <p className="text-sm text-slate-500 max-w-md">{error}</p>
          <Link
            href={INBOX_HREF}
            scroll={false}
            className="mt-6 px-4 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:opacity-90 transition"
          >
            Volver al inbox
          </Link>
        </div>
      ) : (
        <ChatConversationBody
          conversationId={conversationId}
          initialMessages={messages}
          isHumanInTheLoop={conversation?.isHumanInTheLoop ?? false}
          lastMessageDate={
            messages.at(-1)?.sentDate ??
            conversation?.lastMessageDate ??
            null
          }
          channel={conversation?.channel}
          contactTitle={label}
          contactSubtitle={subtitle}
          initials={conversation ? getInitials(conversation) : '??'}
          rating={
            typeof conversation?.rating === 'number'
              ? conversation.rating
              : null
          }
          needsHumanIntervention={
            conversation?.needsHumanIntervention ?? false
          }
          isClosed={conversation?.isClosed ?? false}
        />
      )}
    </section>
  );
}
