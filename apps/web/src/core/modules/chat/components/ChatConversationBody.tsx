'use client';

/**
 * Thread pane + details drawer for one conversation. Owns the shared
 * last-activity and HITL state used by the header, the messages and the
 * composer. The pane is a container-query root so header labels collapse by the
 * thread's own width.
 */

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatConversationDto } from '@vantegrate/api-types';
import type { Message } from '@/core/modules/chat/lib/chatClient';
import ChatDetailsDrawer from './ChatDetailsDrawer';
import ChatThread from './ChatThread';
import ChatThreadHeader from './ChatThreadHeader';
import MessageComposer from './MessageComposer';
import { invalidateInbox, useMarkReadMutation } from '@/core/modules/chat/lib/chatConsoleQueries';

export interface ChatConversationBodyProps {
  conversationId: string;
  initialMessages: Message[];
  /** Position of the oldest loaded message while older ones exist (D65). */
  initialNextCursor?: string | null;
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  channel: string | null | undefined;
  contactTitle: string;
  contactSubtitle: string | null;
  phoneNumber?: string | null;
  rating: number | null;
  needsHumanIntervention: boolean;
  isClosed: boolean;
  /** Assignment and read marker of the caller, as the API sent them (T61). */
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  isUnread?: boolean;
}

export default function ChatConversationBody({
  conversationId,
  initialMessages,
  initialNextCursor = null,
  isHumanInTheLoop,
  lastMessageDate,
  channel,
  contactTitle,
  contactSubtitle,
  phoneNumber = null,
  rating,
  needsHumanIntervention,
  isClosed,
  assignedUserId = null,
  assignedUserName = null,
  isUnread = false,
}: ChatConversationBodyProps) {
  const queryClient = useQueryClient();
  const markRead = useMarkReadMutation(conversationId);
  const [assignee, setAssignee] = useState({ id: assignedUserId, name: assignedUserName });
  const [prevAssignee, setPrevAssignee] = useState({ id: assignedUserId, name: assignedUserName });
  if (prevAssignee.id !== assignedUserId || prevAssignee.name !== assignedUserName) {
    setPrevAssignee({ id: assignedUserId, name: assignedUserName });
    setAssignee({ id: assignedUserId, name: assignedUserName });
  }

  // Opening an unread conversation moves the caller's read marker (T61). One
  // post per (conversation, last message): a refetch that still says unread
  // (the marker only covers inbound messages) or a failed post must not loop.
  // A failure is dropped; the next new message posts again.
  const markReadNow = markRead.mutate;
  const postedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isUnread || !lastMessageDate) return;
    const key = `${conversationId}|${lastMessageDate}`;
    if (postedRef.current === key) return;
    postedRef.current = key;
    markReadNow(lastMessageDate, { onError: () => {} });
  }, [conversationId, isUnread, lastMessageDate, markReadNow]);

  function onConversation(conversation: ChatConversationDto) {
    setAssignee({
      id: conversation.assignedUserId ?? null,
      name: conversation.assignedUserName ?? null,
    });
    void invalidateInbox(queryClient);
  }

  const [latestActivity, setLatestActivity] = useState<string | null>(
    lastMessageDate,
  );
  const [prevLastMessageDate, setPrevLastMessageDate] =
    useState(lastMessageDate);
  if (prevLastMessageDate !== lastMessageDate) {
    setPrevLastMessageDate(lastMessageDate);
    if (lastMessageDate) setLatestActivity(lastMessageDate);
  }

  const [closed, setClosed] = useState(isClosed);
  const [prevClosed, setPrevClosed] = useState(isClosed);
  if (prevClosed !== isClosed) {
    setPrevClosed(isClosed);
    setClosed(isClosed);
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
          isClosed={closed}
          onClosedChange={setClosed}
          phoneNumber={phoneNumber}
          latestActivity={latestActivity}
          onHitlChange={setHitl}
          assignedUserId={assignee.id}
          assignedUserName={assignee.name}
          onConversation={onConversation}
          onAssigneePreview={setAssignee}
          rating={rating}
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
          initialNextCursor={initialNextCursor}
          onLatestActivity={setLatestActivity}
        />
        <MessageComposer
          conversationId={conversationId}
          isHumanInTheLoop={hitl}
          isClosed={closed}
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
        assignedUserName={assignee.name}
      />
    </>
  );
}
