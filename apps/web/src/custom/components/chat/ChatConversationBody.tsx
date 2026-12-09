'use client';

/**
 * Thread pane + details drawer for one conversation. Owns the shared
 * last-activity and HITL state used by the header, the messages and the
 * composer. The pane is a container-query root so header labels collapse by the
 * thread's own width.
 */

import { useState } from 'react';
import type { Message } from '@/custom/lib/chatClient';
import ChatDetailsDrawer from './ChatDetailsDrawer';
import ChatThread from './ChatThread';
import ChatThreadHeader from './ChatThreadHeader';
import MessageComposer from './MessageComposer';

export interface ChatConversationBodyProps {
  conversationId: string;
  initialMessages: Message[];
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  channel: string | null | undefined;
  contactTitle: string;
  contactSubtitle: string | null;
  rating: number | null;
  needsHumanIntervention: boolean;
  isClosed: boolean;
}

export default function ChatConversationBody({
  conversationId,
  initialMessages,
  isHumanInTheLoop,
  lastMessageDate,
  channel,
  contactTitle,
  contactSubtitle,
  rating,
  needsHumanIntervention,
  isClosed,
}: ChatConversationBodyProps) {
  const [latestActivity, setLatestActivity] = useState<string | null>(
    lastMessageDate,
  );
  const [prevLastMessageDate, setPrevLastMessageDate] =
    useState(lastMessageDate);
  if (prevLastMessageDate !== lastMessageDate) {
    setPrevLastMessageDate(lastMessageDate);
    if (lastMessageDate) setLatestActivity(lastMessageDate);
  }

  const [hitl, setHitl] = useState(isHumanInTheLoop);
  const [prevHitl, setPrevHitl] = useState(isHumanInTheLoop);
  if (prevHitl !== isHumanInTheLoop) {
    setPrevHitl(isHumanInTheLoop);
    setHitl(isHumanInTheLoop);
  }

  return (
    <>
      <section
        aria-label="Conversación"
        data-chat-thread
        className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-card"
      >
        <ChatThreadHeader
          conversationId={conversationId}
          contactTitle={contactTitle}
          channel={channel}
          isHumanInTheLoop={hitl}
          needsHumanIntervention={needsHumanIntervention}
          isClosed={isClosed}
          latestActivity={latestActivity}
          onHitlChange={setHitl}
        />

        {/* The bot is muted while a person has control: say it in the thread. */}
        {hitl ? (
          <div
            data-testid="hitl-thread-banner"
            role="status"
            className="flex items-center gap-2 border-b border-status-warning bg-status-warning-soft px-3 py-2 text-xs leading-4 text-status-warning"
          >
            Esta conversación está bajo control humano. El bot no responde.
          </div>
        ) : null}

        <ChatThread
          conversationId={conversationId}
          initialMessages={initialMessages}
          onLatestActivity={setLatestActivity}
        />
        <MessageComposer
          conversationId={conversationId}
          isHumanInTheLoop={hitl}
          lastMessageDate={latestActivity}
        />
      </section>
      <ChatDetailsDrawer
        conversationId={conversationId}
        contactTitle={contactTitle}
        contactSubtitle={contactSubtitle}
        channel={channel}
        isHumanInTheLoop={hitl}
        lastActivity={latestActivity}
        rating={rating}
      />
    </>
  );
}
