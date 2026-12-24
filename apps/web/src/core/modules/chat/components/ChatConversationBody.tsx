'use client';

/**
 * Thread pane + details drawer for one conversation. Owns the shared
 * last-activity and HITL state used by the header, the messages and the
 * composer. The pane is a container-query root so header labels collapse by the
 * thread's own width.
 */

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatAiState } from '@vantegrate/api-types';

/** String form of the API enum (the enum itself is type-only: api-types has no runtime module). */
type AiState = `${ChatAiState}`;
import type {
  ChatConversationDto,
  ChatLineDto,
  ChatRatingStatsDto,
  ChatRelatedRecordDto,
  ChatReplyWindowDto,
} from '@vantegrate/api-types';
import { Clock } from 'lucide-react';
import { replyWindowView, useMinuteClock } from '@/core/modules/chat/lib/chatReplyWindow';
import type { Message } from '@/core/modules/chat/lib/chatClient';
import ChatThread from './ChatThread';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import ChatThreadHeader from './ChatThreadHeader';
import MessageComposer from './MessageComposer';
import { EMAIL_READ_ONLY_COPY, isEmailChannel } from '@/core/modules/chat/lib/emailMessage';
import { chatKeys, patchConversation, useMarkReadMutation } from '@/core/modules/chat/lib/chatConsoleQueries';

const ChatDetailsDrawer = dynamic(() => import('./ChatDetailsDrawer'));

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
  rating: number | null;
  needsHumanIntervention: boolean;
  isClosed: boolean;
  /** Assignment and read marker of the caller, as the API sent them (T61). */
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  isUnread?: boolean;
  /** Header data of the conversation DTO (SF parity); each is absent when the API sends none. */
  channelLine?: ChatLineDto | null;
  segment?: string | null;
  replyWindow?: ChatReplyWindowDto | null;
  callsEnabled?: boolean;
  relatedRecord?: ChatRelatedRecordDto | null;
  aiState?: AiState;
  escalationReason?: string | null;
  ratingStats?: ChatRatingStatsDto | null;
  folderId?: string | null;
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
  rating,
  needsHumanIntervention,
  isClosed,
  assignedUserId = null,
  assignedUserName = null,
  isUnread = false,
  channelLine = null,
  segment = null,
  replyWindow: replyWindowProp = null,
  callsEnabled = false,
  relatedRecord = null,
  aiState,
  escalationReason: escalationReasonProp = null,
  ratingStats = null,
  folderId: folderIdProp = null,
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

  // What the last action answered (assign, take, close, discard…), until the
  // server component sends fresh props.
  const [live, setLive] = useState<ChatConversationDto | null>(null);
  const propsSignature = JSON.stringify([
    isClosed,
    needsHumanIntervention,
    aiState,
    escalationReasonProp,
    folderIdProp,
    replyWindowProp,
  ]);
  const [prevSignature, setPrevSignature] = useState(propsSignature);
  if (prevSignature !== propsSignature) {
    setPrevSignature(propsSignature);
    setLive(null);
  }
  const [renamed, setRenamed] = useState<string | null>(null);
  const [prevTitle, setPrevTitle] = useState(contactTitle);
  if (prevTitle !== contactTitle) {
    setPrevTitle(contactTitle);
    setRenamed(null);
  }

  function onConversation(conversation: ChatConversationDto) {
    setLive(conversation);
    setAssignee({
      id: conversation.assignedUserId ?? null,
      name: conversation.assignedUserName ?? null,
    });
    patchConversation(queryClient, conversation);
    void queryClient.invalidateQueries({ queryKey: ['chat-console', 'view-counts'] });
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

  // The header flips `hitl` before the backend answers; the composer must not
  // send until it has (the API refuses a reply without control: 409).
  const [hitlPending, setHitlPending] = useState(false);
  const [hitl, setHitl] = useState(isHumanInTheLoop);
  const [prevHitl, setPrevHitl] = useState(isHumanInTheLoop);
  if (prevHitl !== isHumanInTheLoop) {
    setPrevHitl(isHumanInTheLoop);
    setHitl(isHumanInTheLoop);
  }

  const closed = live?.isClosed ?? isClosed;
  const needs = live?.needsHumanIntervention ?? needsHumanIntervention;
  const escalationReason = live ? (live.escalationReason ?? null) : escalationReasonProp;
  const folderId = live ? (live.folderId ?? null) : folderIdProp;
  const replyWindow = live ? (live.replyWindow ?? null) : replyWindowProp;
  const stats = live ? (live.ratingStats ?? null) : ratingStats;
  const liveAiState = live?.aiState ?? aiState;
  const shownAiState = hitl
    ? 'human'
    : liveAiState === 'human'
      ? 'bot'
      : liveAiState;
  const title = renamed ?? contactTitle;

  const clock = useMinuteClock(replyWindow != null);
  const windowView = replyWindowView(replyWindow, clock);
  // How long there is to answer is said only to who may answer.
  const canSend = canUseChatTool(useEffectivePermissions(), CHAT_TOOL.send);

  async function refreshThread() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: chatKeys.thread(conversationId) }),
      queryClient.invalidateQueries({ queryKey: ['chat-console', 'conversations'] }),
      queryClient.invalidateQueries({ queryKey: ['chat-console', 'view-counts'] }),
    ]);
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
          contactTitle={title}
          contactSubtitle={contactSubtitle}
          channel={channel}
          isHumanInTheLoop={hitl}
          needsHumanIntervention={needs}
          isClosed={closed}
          latestActivity={latestActivity}
          onHitlChange={setHitl}
          onHitlPendingChange={setHitlPending}
          assignedUserId={assignee.id}
          assignedUserName={assignee.name}
          onConversation={onConversation}
          channelLine={channelLine}
          segment={segment}
          callsEnabled={callsEnabled}
          relatedRecord={relatedRecord}
          aiState={shownAiState}
          escalationReason={escalationReason}
          ratingStats={stats}
          folderId={folderId}
          onRenamed={setRenamed}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['chat-console', 'view-counts'] });
          }}
          onRefresh={refreshThread}
        />

        {windowView && canSend ? (
          <div
            data-testid="reply-window-strip"
            role="status"
            className={`flex items-center gap-2 border-b px-3 py-1.5 text-xs ${
              windowView.urgent
                ? 'border-status-warning bg-status-warning-soft text-status-warning'
                : 'border-border-subtle bg-surface-alt text-text-muted'
            }`}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{windowView.text}</span>
          </div>
        ) : null}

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
          channel={channel}
          onLatestActivity={setLatestActivity}
        />
        {isEmailChannel(channel) ? (
          <p
            role="status"
            className="shrink-0 border-t border-border-subtle bg-surface px-3 py-3 text-sm text-text-muted"
          >
            {EMAIL_READ_ONLY_COPY}
          </p>
        ) : (
          <MessageComposer
            conversationId={conversationId}
            isHumanInTheLoop={hitl}
            lastMessageDate={latestActivity}
            replyWindowClosed={windowView ? !windowView.open : false}
            controlPending={hitlPending}
          />
        )}
      </section>
      <ChatDetailsDrawer
        conversationId={conversationId}
        contactTitle={title}
        contactSubtitle={contactSubtitle}
        channel={channel}
        isHumanInTheLoop={hitl}
        lastActivity={latestActivity}
        assignedUserName={assignee.name}
        rating={rating}
      />
    </>
  );
}
