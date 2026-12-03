'use client';

/**
 * Owns shared last-activity + HITL for thread header, messages, and composer.
 */

import { useState } from 'react';
import Link from 'next/link';
import type { Message } from '@/custom/lib/chatClient';
import ChannelAvatar from './ChannelAvatar';
import ConversationRating from './ConversationRating';
import ChatThread from './ChatThread';
import MessageComposer from './MessageComposer';
import HitlControlButton from './HitlControlButton';
import SummarizeButton from './SummarizeButton';

const INBOX_HREF = '/sellium/chat-console';

export interface ChatConversationBodyProps {
  conversationId: string;
  initialMessages: Message[];
  isHumanInTheLoop: boolean;
  lastMessageDate: string | null;
  channel: string | null | undefined;
  contactTitle: string;
  contactSubtitle: string | null;
  initials: string;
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
  initials,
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
      <div className="flex items-start justify-between gap-3 px-5 py-3 border-b border-border-subtle bg-surface">
        <div className="flex items-start gap-3 min-w-0">
          <Link
            href={INBOX_HREF}
            scroll={false}
            className="md:hidden text-slate-500 hover:text-slate-700 mt-1"
            aria-label="Volver"
          >
            <svg
              className="w-5 h-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 19l-7-7 7-7"
              />
            </svg>
          </Link>
          <ChannelAvatar
            channel={channel}
            initials={initials}
            size="lg"
            statusClassName={hitl ? 'bg-primary' : 'bg-text-muted/40'}
          />
          <div className="min-w-0 flex flex-col gap-1">
            <div className="text-base font-bold text-text-main truncate leading-tight">
              {contactTitle}
            </div>
            {contactSubtitle ? (
              <p className="text-[11px] text-text-muted truncate leading-tight">
                {contactSubtitle}
              </p>
            ) : null}
            <ConversationRating
              conversationId={conversationId}
              initialRating={rating}
              align="start"
            />
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {needsHumanIntervention ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-secondary/10 text-secondary text-[11px] font-medium">
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-secondary"
                    aria-hidden
                  />
                  Prioridad
                </span>
              ) : null}
              {hitl ? (
                <span className="px-2 py-0.5 rounded-md bg-primary-soft text-primary text-[11px] font-semibold">
                  Tomado por humano
                </span>
              ) : null}
              {isClosed ? (
                <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px] font-semibold">
                  Cerrada
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <SummarizeButton conversationId={conversationId} />
          <HitlControlButton
            conversationId={conversationId}
            isHumanInTheLoop={hitl}
            lastMessageDate={latestActivity}
            onHitlChange={setHitl}
          />
        </div>
      </div>

      {/* Full-width HITL banner above the thread so the operator (and
          anyone watching the screen) sees at a glance that the bot is
          muted and the conversation is under human control. The small
          chip in the header next to the name remains as a secondary
          cue; this banner is the primary one. Mirrors the banner the
          public widget shows in bravik-front
          (src/components/layout/FloatingActions.tsx) for symmetry. */}
      {hitl ? (
        <div
          data-testid="hitl-thread-banner"
          role="status"
          className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-[12px] leading-snug text-amber-900"
        >
          <span>
            Esta conversación está bajo control humano. El bot no responde.
          </span>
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
    </>
  );
}
