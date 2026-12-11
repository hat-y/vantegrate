'use client';

/**
 * ChatThreadHeader — one-line header: name, channel tag + most urgent status
 * tag + "+N", Tomar/Devolver, info button, ⋮ menu. Labels collapse by the
 * thread's width (container queries). On phone: back | name + channel | take | ⋮.
 *
 * Asignar lives in the ⋮ menu (T61 assign route) and needs
 * `tool.chat-console-transfer:execute` (hidden without it, fail-closed while the
 * permissions load); the assignee shows as a tag; Cerrar is omitted because no endpoint closes a conversation today.
 */

import { useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, Info } from 'lucide-react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { getChannelLabel } from '@/core/lib/format';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { getChannelIconSrc } from './ChannelGlyph';
import ChatAssignPanel from './ChatAssignPanel';
import { useChatConsoleMode } from './ChatConsoleMode';
import ChatThreadMenu from './ChatThreadMenu';
import HitlControlButton from './HitlControlButton';
import { conversationStatuses, type StatusTag } from './chatConsoleModel';

export interface ChatThreadHeaderProps {
  conversationId: string;
  contactTitle: string;
  channel: string | null | undefined;
  isHumanInTheLoop: boolean;
  needsHumanIntervention: boolean;
  isClosed: boolean;
  latestActivity: string | null;
  onHitlChange: (next: boolean) => void;
  assignedUserId: string | null;
  assignedUserName: string | null;
  /** The conversation the backend answered to an assign / take / return. */
  onConversation: (conversation: ChatConversationDto) => void;
}

const TONE: Record<StatusTag['key'], string> = {
  closed: 'border-border-subtle bg-surface-alt text-text-muted',
  needs: 'border-status-warning bg-status-warning-soft text-status-warning',
  human: 'border-status-info bg-status-info-soft text-status-info',
  agent: 'border-border-subtle bg-surface-alt text-text-muted',
};

const TAG =
  'inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-xs font-medium whitespace-nowrap';

export default function ChatThreadHeader(props: ChatThreadHeaderProps) {
  const { breakpoint, drawerOpen, openDrawer, closeDrawer } =
    useChatConsoleChrome();
  const { basePath: INBOX_HREF } = useChatConsoleMode();
  const phone = breakpoint === 'phone';
  const statuses = conversationStatuses(props);
  const [first, ...rest] = statuses;
  const restTitle = rest.map((s) => s.label).join(' · ');
  const allTitle = statuses.map((s) => s.label).join(' · ');
  const channelIcon = getChannelIconSrc(props.channel);
  const channelLabel = getChannelLabel(props.channel) || 'Canal';
  const [assigning, setAssigning] = useState(false);
  const canTransfer = canUseChatTool(useEffectivePermissions(), CHAT_TOOL.transfer);

  return (
    <header
      className={`relative flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface ${
        phone ? 'min-h-14 px-1 py-1.5' : 'h-12 pl-3 pr-2'
      }`}
    >
      {phone ? (
        <Link
          href={INBOX_HREF}
          scroll={false}
          aria-label="Volver a las conversaciones"
          title="Volver a las conversaciones"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface-alt"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden />
        </Link>
      ) : null}
      <div className={`flex min-w-0 flex-1 items-center gap-2 ${phone ? 'flex-col items-start gap-0' : ''}`}>
        <h2
          tabIndex={-1}
          className="min-w-24 shrink truncate text-base font-semibold leading-snug tracking-tight"
        >
          {props.contactTitle}
        </h2>
        <div className="flex min-w-0 items-center gap-2 overflow-hidden">
          <span className={`${TAG} border-border-subtle bg-surface-alt text-text-muted`}>
            {channelIcon ? (
              // eslint-disable-next-line @next/next/no-img-element -- static brand SVG from /public
              <img src={channelIcon} alt="" width={16} height={16} className="h-4 w-4 rounded" />
            ) : null}
            <span>{channelLabel}</span>
          </span>
          {props.assignedUserName ? (
            <span
              data-testid="assignee-tag"
              title={`Asignada a ${props.assignedUserName}`}
              className={`${TAG} border-primary bg-primary-soft text-text-main`}
            >
              Asignada a {props.assignedUserName}
            </span>
          ) : null}
          {phone ? null : (
            <>
              <span
                data-testid="status-tag"
                className={`${TAG} ${TONE[first.key]} @max-[690px]:hidden`}
              >
                {first.label}
              </span>
              {rest.length > 0 ? (
                <span
                  role="img"
                  title={restTitle}
                  aria-label={`Otros estados: ${restTitle}`}
                  className={`${TAG} border-border-subtle bg-surface-alt font-semibold text-text-muted @max-[690px]:hidden`}
                >
                  +{rest.length}
                </span>
              ) : null}
              <span
                role="img"
                title={allTitle}
                aria-label={`Estados: ${allTitle}`}
                className={`${TAG} hidden border-border-subtle bg-surface-alt font-semibold text-text-muted @max-[690px]:inline-flex`}
              >
                +{statuses.length}
              </span>
            </>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <HitlControlButton
          conversationId={props.conversationId}
          isHumanInTheLoop={props.isHumanInTheLoop}
          lastMessageDate={props.latestActivity}
          onHitlChange={props.onHitlChange}
          onConversation={props.onConversation}
        />
        {phone ? null : (
          <button
            type="button"
            aria-label="Detalles del contacto"
            title="Detalles del contacto"
            aria-expanded={drawerOpen}
            aria-controls="chat-drawer-panel"
            onClick={(e) =>
              drawerOpen ? closeDrawer() : openDrawer('detalles', e.currentTarget)
            }
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border ${
              drawerOpen
                ? 'border-primary bg-primary-soft'
                : 'border-border-strong bg-surface hover:bg-surface-alt'
            }`}
          >
            <Info className="h-4 w-4" aria-hidden />
          </button>
        )}
        <ChatThreadMenu
          heading={props.contactTitle}
          onAssign={canTransfer ? () => setAssigning(true) : undefined}
        />
      </div>
      {assigning && canTransfer ? (
        <ChatAssignPanel
          conversationId={props.conversationId}
          assignedUserId={props.assignedUserId}
          onAssigned={props.onConversation}
          onClose={() => setAssigning(false)}
        />
      ) : null}
    </header>
  );
}
