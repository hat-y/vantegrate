/**
 * ChatConsoleThreadView — server side of the thread pane for one conversation
 * (messages + the conversation row), rendered inside the compact frame.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { chatClient, type Conversation, type Message } from '@/custom/lib/chatClient';
import { extractPhoneFromMessages, getContactDisplay } from '@/custom/lib/format';
import ChatConversationBody from './ChatConversationBody';

const INBOX_HREF = '/sellium/chat-console';

export default async function ChatConsoleThreadView({
  conversationId,
}: {
  conversationId: string;
}) {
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

  if (!conversation && !error) notFound();

  if (error) {
    return (
      <section className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-lg border border-border-subtle bg-surface p-8 text-center shadow-card">
        <h2 className="mb-1 text-lg font-semibold text-text-main">
          No se pudo cargar la conversación
        </h2>
        <p className="max-w-md text-sm text-text-muted">{error}</p>
        <Link
          href={INBOX_HREF}
          scroll={false}
          className="mt-6 inline-flex h-11 items-center rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-text-main hover:bg-primary-soft"
        >
          Volver al inbox
        </Link>
      </section>
    );
  }

  // The list helper still types the legacy shape; the body is the T61 DTO.
  const assignment: Partial<Pick<ChatConversationDto, 'assignedUserId' | 'assignedUserName' | 'isUnread'>> =
    (conversation ?? {}) as Partial<ChatConversationDto>;
  const contact = conversation
    ? getContactDisplay(conversation)
    : { title: 'Sin nombre', subtitle: '' };
  const subtitle =
    contact.subtitle || (messages.length > 0 ? extractPhoneFromMessages(messages) : null);

  return (
    <ChatConversationBody
      conversationId={conversationId}
      initialMessages={messages}
      isHumanInTheLoop={conversation?.isHumanInTheLoop ?? false}
      lastMessageDate={messages.at(-1)?.sentDate ?? conversation?.lastMessageDate ?? null}
      channel={conversation?.channel}
      contactTitle={contact.title}
      contactSubtitle={subtitle || null}
      rating={typeof conversation?.rating === 'number' ? conversation.rating : null}
      needsHumanIntervention={conversation?.needsHumanIntervention ?? false}
      isClosed={conversation?.isClosed ?? false}
      assignedUserId={assignment.assignedUserId ?? null}
      assignedUserName={assignment.assignedUserName ?? null}
      isUnread={assignment.isUnread ?? false}
    />
  );
}
