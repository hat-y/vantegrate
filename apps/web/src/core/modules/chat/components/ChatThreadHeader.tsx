'use client';

/**
 * ChatThreadHeader — one-line header: name, channel tag + most urgent status
 * tag + "+N", Tomar/Devolver, info button, ⋮ menu. Labels collapse by the
 * thread's width (container queries). On phone: back | name + channel | take | ⋮.
 *
 * Asignar is a header button (T61 assign route) and needs
 * `tool.chat-console-transfer:execute` (hidden without it, fail-closed while the
 * permissions load). It opens a modal of the company's operators. Cerrar and
 * mover de carpeta y bloquear need `tool.chat-console-send:execute`. Llamar opens
 * WhatsApp when the contact has a phone. Ver ficha opens the Customer whose
 * phone matches, and only for someone who can read customers.
 */

import { useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Check, ChevronLeft, Info, Pencil, Phone, RefreshCw, Undo2, UserRound } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { getChannelLabel } from '@/core/lib/format';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { getBlockState, patchClosed, patchDisplayName } from '@/core/modules/chat/lib/chatApi';
import { invalidateInbox } from '@/core/modules/chat/lib/chatConsoleQueries';
import { usePathname } from 'next/navigation';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { chatConsoleBase, conversationStatuses, type StatusTag } from './chatConsoleModel';
import { getChannelIconSrc } from './ChannelGlyph';
import ChatThreadMenu from './ChatThreadMenu';
import ConversationRating from './ConversationRating';
import HitlControlButton from './HitlControlButton';

const ChatAssignPanel = dynamic(() => import('./ChatAssignPanel'));

export interface ChatThreadHeaderProps {
  conversationId: string;
  contactTitle: string;
  channel: string | null | undefined;
  isHumanInTheLoop: boolean;
  needsHumanIntervention: boolean;
  isClosed: boolean;
  onClosedChange?: (closed: boolean) => void;
  phoneNumber?: string | null;
  latestActivity: string | null;
  rating: number | null;
  onHitlChange: (next: boolean) => void;
  assignedUserId: string | null;
  assignedUserName: string | null;
  /** The conversation the backend answered to an assign / take / return. */
  onConversation: (conversation: ChatConversationDto) => void;
  /** Assignee tag before the assign POST returns. Revert by passing the previous pair. */
  onAssigneePreview?: (next: { id: string | null; name: string | null }) => void;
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
  const inboxHref = chatConsoleBase(usePathname());
  const phone = breakpoint === 'phone';
  const statuses = conversationStatuses(props);
  const [first, ...rest] = statuses;
  const restTitle = rest.map((s) => s.label).join(' · ');
  const allTitle = statuses.map((s) => s.label).join(' · ');
  const channelIcon = getChannelIconSrc(props.channel);
  const channelLabel = getChannelLabel(props.channel) || 'Canal';
  const [assigning, setAssigning] = useState(false);
  const [title, setTitle] = useState(props.contactTitle);
  const [prevTitle, setPrevTitle] = useState(props.contactTitle);
  if (prevTitle !== props.contactTitle) {
    setPrevTitle(props.contactTitle);
    setTitle(props.contactTitle);
  }
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [renameError, setRenameError] = useState<string | null>(null);
  const savingName = useRef(false);
  const savingClosed = useRef(false);
  const queryClient = useQueryClient();
  const perms = useEffectivePermissions();
  const canTransfer = canUseChatTool(perms, CHAT_TOOL.transfer);
  const canSend = canUseChatTool(perms, CHAT_TOOL.send);
  const canRead = canUseChatTool(perms, CHAT_TOOL.read);
  const block = useQuery({
    queryKey: ['chat-console', 'block', props.conversationId],
    queryFn: () => getBlockState(props.conversationId),
    enabled: canRead,
  });
  const contactBlocked = block.data?.blocked === true;
  const [closed, setClosed] = useState(props.isClosed);
  const [prevClosed, setPrevClosed] = useState(props.isClosed);
  if (prevClosed !== props.isClosed) {
    setPrevClosed(props.isClosed);
    setClosed(props.isClosed);
  }
  const phoneDigits = (props.phoneNumber ?? '').replace(/\D/g, '');
  const whatsappCall =
    props.channel?.toLowerCase() === 'whatsapp' && phoneDigits.length >= 8
      ? `https://wa.me/${phoneDigits}`
      : null;

  async function toggleClosed() {
    if (savingClosed.current) return;
    savingClosed.current = true;
    const next = !closed;
    const previous = closed;
    setClosed(next);
    props.onClosedChange?.(next);
    try {
      await patchClosed(props.conversationId, next);
      void invalidateInbox(queryClient);
    } catch {
      setClosed(previous);
      props.onClosedChange?.(previous);
      setRenameError(next ? 'No se pudo cerrar la conversación.' : 'No se pudo reabrir la conversación.');
    } finally {
      savingClosed.current = false;
    }
  }

  async function saveName() {
    if (savingName.current) return;
    savingName.current = true;
    const next = draft.trim();
    if (!next || next === title) {
      setEditing(false);
      savingName.current = false;
      return;
    }
    const previous = title;
    setTitle(next);
    setEditing(false);
    try {
      await patchDisplayName(props.conversationId, next);
    } catch {
      setTitle(previous);
      setRenameError('No se pudo renombrar el contacto.');
    } finally {
      savingName.current = false;
    }
  }

  return (
    <>
    <header
      className={`relative flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface ${
        phone ? 'min-h-14 px-1 py-1.5' : 'h-12 pl-3 pr-2'
      }`}
    >
      {phone ? (
        <Link
          href={inboxHref}
          scroll={false}
          aria-label="Volver a las conversaciones"
          title="Volver a las conversaciones"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface-alt"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden />
        </Link>
      ) : null}
      <div className={`flex min-w-0 flex-1 items-center gap-2 ${phone ? 'flex-col items-start gap-0' : ''}`}>
        {editing ? (
          <input
            value={draft}
            aria-label="Nombre del contacto"
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveName();
              }
              if (e.key === 'Escape') setEditing(false);
            }}
            onBlur={() => void saveName()}
            className="h-8 min-w-24 flex-1 rounded-lg border border-border-subtle bg-surface px-2 text-base font-semibold text-text-main outline-none focus:border-primary focus:ring-1 focus:ring-primary"
          />
        ) : (
          <h2
            tabIndex={-1}
            className="min-w-24 shrink truncate text-base font-semibold leading-snug tracking-tight"
          >
            {title}
          </h2>
        )}
        {phone || editing ? null : (
          <button
            type="button"
            aria-label="Renombrar contacto"
            title="Renombrar contacto"
            onClick={() => {
              setDraft(title);
              setRenameError(null);
              setEditing(true);
            }}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt"
          >
            <Pencil className="h-4 w-4" aria-hidden />
          </button>
        )}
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
        {canTransfer ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={assigning}
            aria-label={
              props.assignedUserName
                ? `Asignar o transferir (asignada a ${props.assignedUserName})`
                : 'Asignar o transferir (sin asignar)'
            }
            title={props.assignedUserName ? `Asignada a ${props.assignedUserName}` : 'Sin asignar'}
            onClick={() => setAssigning(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2 text-sm hover:bg-surface-alt"
          >
            <UserRound className="h-4 w-4 shrink-0" aria-hidden />
            <span className="@max-[780px]:hidden">{props.assignedUserName ?? 'Sin asignar'}</span>
          </button>
        ) : null}
        {whatsappCall ? (
          <a
            href={whatsappCall}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Llamar por WhatsApp a ${title}`}
            title={`Llamar por WhatsApp a ${title}`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border-strong bg-surface hover:bg-surface-alt"
          >
            <Phone className="h-4 w-4" aria-hidden />
          </a>
        ) : null}
        <HitlControlButton
          conversationId={props.conversationId}
          isHumanInTheLoop={props.isHumanInTheLoop}
          lastMessageDate={props.latestActivity}
          onHitlChange={props.onHitlChange}
          onConversation={props.onConversation}
        />
        {canSend ? (
          <button
            type="button"
            aria-label={closed ? 'Reabrir la conversación' : 'Cerrar la conversación'}
            title={closed ? 'Reabrir la conversación' : 'Cerrar la conversación'}
            onClick={() => void toggleClosed()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2 text-sm hover:bg-surface-alt"
          >
            {closed ? <Undo2 className="h-4 w-4 shrink-0" aria-hidden /> : <Check className="h-4 w-4 shrink-0" aria-hidden />}
            <span className="@max-[780px]:hidden">{closed ? 'Reabrir' : 'Cerrar'}</span>
          </button>
        ) : null}
        {phone ? null : (
          <button
            type="button"
            aria-label="Actualizar conversación"
            title="Actualizar conversación"
            onClick={() =>
              void queryClient.invalidateQueries({
                queryKey: ['chat-console', 'thread-poll', props.conversationId],
              })
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border-strong bg-surface hover:bg-surface-alt"
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
          </button>
        )}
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
          conversationId={props.conversationId}
          heading={props.contactTitle}
          blocked={contactBlocked}
        />
      </div>
      {assigning && canTransfer ? (
        <ChatAssignPanel
          conversationId={props.conversationId}
          assignedUserId={props.assignedUserId}
          assignedUserName={props.assignedUserName}
          onPreview={props.onAssigneePreview ?? (() => undefined)}
          onAssigned={props.onConversation}
          onClose={() => setAssigning(false)}
        />
      ) : null}
    </header>
    <div className="flex h-8 shrink-0 items-center gap-3 border-b border-border-subtle bg-surface px-3">
      <ConversationRating
        conversationId={props.conversationId}
        initialRating={props.rating}
        align="start"
      />
      {contactBlocked ? (
        <p className="truncate text-xs text-text-muted">Contacto bloqueado</p>
      ) : null}
      {renameError ? (
        <p role="alert" className="truncate text-xs text-status-danger">
          {renameError}
        </p>
      ) : null}
    </div>
    </>
  );
}
