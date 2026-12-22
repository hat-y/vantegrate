/**
 * ChatConsoleThreadView — server side of the thread pane for one conversation
 * (messages + the conversation row), rendered inside the compact frame.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ChatConversationDto, ChatMessageDto } from '@vantegrate/api-types';
import { getConversationServer, listMessagesServer } from '@/core/modules/chat/lib/chatServer';
import { toConsoleConversation } from '@/core/modules/chat/lib/consoleConversation';
import {
  extractPhoneFromMessages,
  formatPhone,
  getContactDisplay,
  isWhatsAppChannel,
} from '@/core/lib/format';
import ChatConversationBody from './ChatConversationBody';
import RetryButton from './RetryButton';
import { CONSOLE_BASE_PATH, type ChatConsoleMode } from './chatConsoleModel';

export default async function ChatConsoleThreadView({
  conversationId,
  mode = 'sellium',
  basePath,
}: {
  conversationId: string;
  mode?: ChatConsoleMode;
  /** List URL when the thread is open under Arconte. */
  basePath?: string;
}) {
  const INBOX_HREF = basePath ?? CONSOLE_BASE_PATH[mode];
  let conversation: ChatConversationDto | null = null;
  let messages: ChatMessageDto[] = [];
  let nextCursor: string | null = null;
  let error: string | null = null;

  try {
    const [thread, found] = await Promise.all([
      listMessagesServer(conversationId, 100),
      getConversationServer(conversationId),
    ]);
    messages = thread.messages;
    nextCursor = thread.nextCursor;
    conversation = found;
  } catch {
    // The message stays generic: the thrown text can name the session cookie or the status body.
    error = 'No se pudo cargar la conversación. Reintentá en un momento.';
  }

  if (!conversation && !error) notFound();

  if (error) {
    return (
      <section className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-lg border border-border-subtle bg-surface p-8 text-center shadow-card">
        <h2 className="mb-1 text-lg font-semibold text-text-main">
          No se pudo cargar la conversación
        </h2>
        <p className="max-w-md text-sm text-text-muted">{error}</p>
        <RetryButton />
        <Link
          href={INBOX_HREF}
          scroll={false}
          className="mt-6 inline-flex h-11 items-center rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-text-main hover:bg-primary-soft"
        >
          Volver a la bandeja de entrada
        </Link>
      </section>
    );
  }

  const contact = conversation
    ? getContactDisplay(toConsoleConversation(conversation))
    : { title: 'Sin nombre', subtitle: '' };
  // Only a WhatsApp session key is a phone; any other channel shows none.
  const whatsapp = isWhatsAppChannel(conversation?.channel);
  const phone = !whatsapp
    ? null
    : (conversation?.phoneNumber ? formatPhone(conversation.phoneNumber) : '') ||
      (messages.length > 0 ? extractPhoneFromMessages(messages) : null);

  return (
    <ChatConversationBody
      conversationId={conversationId}
      initialMessages={messages}
      initialNextCursor={nextCursor}
      isHumanInTheLoop={conversation?.isHumanInTheLoop ?? false}
      lastMessageDate={messages.at(-1)?.sentDate ?? conversation?.lastMessageDate ?? null}
      channel={conversation?.channel}
      contactTitle={contact.title}
      contactSubtitle={phone || null}
      rating={typeof conversation?.rating === 'number' ? conversation.rating : null}
      needsHumanIntervention={conversation?.needsHumanIntervention ?? false}
      isClosed={conversation?.isClosed ?? false}
      assignedUserId={conversation?.assignedUserId ?? null}
      assignedUserName={conversation?.assignedUserName ?? null}
      isUnread={conversation?.isUnread ?? false}
      channelLine={conversation?.channelLine ?? null}
      segment={conversation?.segment ?? null}
      replyWindow={conversation?.replyWindow ?? null}
      callsEnabled={conversation?.callsEnabled ?? false}
      relatedRecord={conversation?.relatedRecord ?? null}
      aiState={conversation?.aiState}
      escalationReason={conversation?.escalationReason ?? null}
      ratingStats={conversation?.ratingStats ?? null}
      folderId={conversation?.folderId ?? null}
    />
  );
}
