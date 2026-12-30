'use client';

/**
 * ChatThreadHeader — the two-row header of the thread, as the compact branch of
 * the Salesforce conversation console draws it.
 *
 * Row 1: avatar (initials + channel glyph, dot live/closed), name with a pencil
 * to rename it, "canal · teléfono", line badge and segment, and on the right the
 * assignee button, Tomar/Devolver, Refrescar, Llamar and the ⋮ menu.
 * Row 2: the status strip (needs a person, who has the control, closed, who
 * answers, rating, reason).
 *
 * Asignar needs `tool.chat-console-transfer:execute` (hidden without it). The (i)
 * button is gone: Salesforce has no equivalent, Detalles lives in ⋮.
 */

import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronLeft, Pencil, Phone, RefreshCw, Star, User, X } from 'lucide-react';
import type {
  ChatAiState,
  ChatConversationDto,
  ChatLineDto,
  ChatRatingStatsDto,
  ChatRelatedRecordDto,
} from '@vantegrate/api-types';
import { getChannelLabel, getInitials, WEB_VISITOR_LABEL } from '@/core/lib/format';
import { Avatar } from '@/core/components/ui/Avatar';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { CHAT_TOOL, canUseChatTool } from '@/core/modules/chat/lib/chatToolGate';
import { getBlockState } from '@/core/modules/chat/lib/chatApi';
import {
  conversationActionErrorMessage,
  fileErrorMessage,
  renameErrorMessage,
} from '@/core/modules/chat/lib/chatMessages';
import {
  useConversationActionMutation,
  useFileMutation,
  useOperatorsQuery,
  useRenameMutation,
} from '@/core/modules/chat/lib/chatConsoleQueries';

/** String form of the API enum (the enum itself is type-only: api-types has no runtime module). */
type AiState = `${ChatAiState}`;
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { getChannelIconSrc } from './ChannelGlyph';
import { useListHref } from './BackToList';
import { useChatConsoleMode } from './ChatConsoleMode';
import ChatThreadMenu, { type ChatThreadMenuItem } from './ChatThreadMenu';
import HitlControlButton from './HitlControlButton';

const ChatAssignPanel = dynamic(() => import('./ChatAssignPanel'));

export interface ChatThreadHeaderProps {
  conversationId: string;
  contactTitle: string;
  /** Formatted phone; only WhatsApp has one. */
  contactSubtitle?: string | null;
  channel: string | null | undefined;
  isHumanInTheLoop: boolean;
  needsHumanIntervention: boolean;
  isClosed: boolean;
  latestActivity: string | null;
  onHitlChange: (next: boolean) => void;
  onHitlPendingChange?: (pending: boolean) => void;
  /** On a phone the composer offers «Tomar el control» itself: one button is enough. */
  controlInComposer?: boolean;
  /** Take / return in flight, from here or from the composer. */
  controlPending?: boolean;
  assignedUserId: string | null;
  assignedUserName: string | null;
  /** The conversation the backend answered to an assign / take / return / close / discard. */
  onConversation: (conversation: ChatConversationDto) => void;
  channelLine?: ChatLineDto | null;
  segment?: string | null;
  callsEnabled?: boolean;
  relatedRecord?: ChatRelatedRecordDto | null;
  aiState?: AiState;
  escalationReason?: string | null;
  ratingStats?: ChatRatingStatsDto | null;
  folderId?: string | null;
  /** The name the contact was renamed to. */
  onRenamed?: (displayName: string) => void;
  /** Close / reopen / discard / file answered: the thread should refetch. */
  onChanged?: () => void;
  /** "Refrescar": refetch the thread. */
  onRefresh?: () => Promise<void> | void;
}

/** The longest name that leaves a phone's header room to say «Devolver» in words. */
const WORDS_FIT = 22;

const CHIP =
  'inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-xs font-medium whitespace-nowrap';

const AI_CHIP: Record<AiState, { label: string; tone: string }> = {
  bot: { label: 'Con el bot', tone: 'border-border-subtle bg-surface-alt text-text-muted' },
  human: { label: 'Con una persona', tone: 'border-status-info bg-status-info-soft text-status-info' },
  paused: { label: 'Pausado', tone: 'border-status-warning bg-status-warning-soft text-status-warning' },
};

/** `wa.me` when the conversation is WhatsApp and the subtitle has a phone. */
function whatsAppCallHref(
  channel: string | null | undefined,
  subtitle: string | null | undefined,
): string | null {
  if ((channel ?? '').toLowerCase() !== 'whatsapp') return null;
  const digits = (subtitle ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? `https://wa.me/${digits}` : null;
}

/** Route of a linked record; only the objects the web app has a page for. */
function recordHref(record: ChatRelatedRecordDto | null | undefined): string | null {
  if (!record) return null;
  return record.objectApiName.toLowerCase() === 'customer'
    ? `/sellium/customers/${encodeURIComponent(record.id)}`
    : null;
}

function Stars({ stats }: { stats: ChatRatingStatsDto }) {
  const filled = Math.round(stats.average);
  const avg = stats.average.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  return (
    <span
      data-testid="rating-stars"
      role="img"
      aria-label={`Calificación ${avg} de 5 (${stats.count})`}
      title={`Calificación ${avg} de 5`}
      className="inline-flex items-center gap-0.5 text-xs text-text-muted"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden
          data-filled={n <= filled ? 'true' : 'false'}
          className={`h-3.5 w-3.5 ${n <= filled ? 'fill-current text-status-warning' : 'text-border-strong'}`}
        />
      ))}
      <span>({stats.count})</span>
    </span>
  );
}

export default function ChatThreadHeader(props: ChatThreadHeaderProps) {
  const { breakpoint } = useChatConsoleChrome();
  const { basePath } = useChatConsoleMode();
  const INBOX_HREF = useListHref(basePath);
  const phone = breakpoint === 'phone';
  const perms = useEffectivePermissions();
  const operators = useOperatorsQuery(true);
  const channelIcon = getChannelIconSrc(props.channel);
  const channelLabel = getChannelLabel(props.channel) || 'Canal';
  const [assigning, setAssigning] = useState(false);
  const assigneePhoto = operators.data?.operators?.find((o) => o.id === props.assignedUserId)?.photoUrl;
  const canTransfer = canUseChatTool(perms, CHAT_TOOL.transfer);
  const canRead = canUseChatTool(perms, CHAT_TOOL.read);
  const blockState = useQuery({
    queryKey: ['chat-console', 'block', props.conversationId],
    queryFn: () => getBlockState(props.conversationId),
    enabled: canRead && !perms.loading,
  });
  const contactBlocked = blockState.data?.blocked === true;
  const whatsAppHref = whatsAppCallHref(props.channel, props.contactSubtitle);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const action = useConversationActionMutation(props.conversationId, props.onConversation);
  const rename = useRenameMutation(props.conversationId, (name) => {
    props.onRenamed?.(name);
    setRenaming(false);
  });
  const file = useFileMutation(props.conversationId, () => props.onChanged?.());

  // Renaming and filing into a folder ask the grant to send.
  const canRename = canUseChatTool(perms, CHAT_TOOL.send);
  const canClose = canUseChatTool(perms, CHAT_TOOL.close);
  const canDismiss = canUseChatTool(perms, CHAT_TOOL.dismiss);
  const canReadCustomers = canUseChatTool(perms, 'customers:read');
  const holdsControl =
    props.isHumanInTheLoop &&
    !!props.assignedUserId &&
    operators.data?.currentUserId === props.assignedUserId;
  const aiState = props.aiState ?? (props.isHumanInTheLoop ? 'human' : 'bot');
  const ai = AI_CHIP[aiState];
  const touch = phone ? 'h-11' : 'h-8';
  const iconButton = `inline-flex ${phone ? 'h-11 w-11' : 'h-8 w-8 border border-border-strong'} items-center justify-center rounded-lg bg-surface hover:bg-surface-alt disabled:opacity-60`;
  const subtitle = [channelLabel, props.contactSubtitle].filter(Boolean).join(' · ');

  function startRename() {
    setDraft(props.contactTitle === WEB_VISITOR_LABEL ? '' : props.contactTitle);
    setError(null);
    setRenaming(true);
  }

  function saveRename() {
    const name = draft.trim();
    if (!name || rename.isPending) return;
    setError(null);
    rename.mutate(name, { onError: (err) => setError(renameErrorMessage(err)) });
  }

  function run(kind: 'close' | 'reopen' | 'discard') {
    setError(null);
    action.mutate(kind, {
      onSuccess: () => props.onChanged?.(),
      onError: (err) => setError(conversationActionErrorMessage(err, kind)),
    });
  }

  function fileInto(folderId: string | null) {
    setError(null);
    file.mutate(folderId, { onError: (err) => setError(fileErrorMessage(err)) });
  }

  async function refresh() {
    if (refreshing || !props.onRefresh) return;
    setRefreshing(true);
    try {
      await props.onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  // A phone has room for the name, the main action and the menu: the rest goes into the menu.
  const bare = phone && renaming;
  const callHref =
    props.callsEnabled && props.contactSubtitle ? `tel:${props.contactSubtitle.replace(/[^\d+]/g, '')}` : null;
  const menuExtras: ChatThreadMenuItem[] = phone
    ? [
        ...(canTransfer ? [{ label: 'Asignar', Icon: User, onSelect: () => setAssigning(true) }] : []),
        ...(canRename ? [{ label: 'Renombrar el contacto', Icon: Pencil, onSelect: startRename }] : []),
        ...(props.onRefresh
          ? [{ label: 'Refrescar la conversación', Icon: RefreshCw, onSelect: () => void refresh() }]
          : []),
        ...(callHref ? [{ label: 'Llamar', Icon: Phone, href: callHref }] : []),
        ...(whatsAppHref ? [{ label: 'Llamar por WhatsApp', Icon: Phone, href: whatsAppHref, newTab: true }] : []),
      ]
    : [];
  // One line under the name on a phone: what the person needs now, else who it is.
  const state = props.isClosed
    ? 'Cerrada'
    : contactBlocked
      ? 'Contacto bloqueado'
      : props.needsHumanIntervention
        ? 'Necesita persona'
        : aiState === 'bot'
          ? null
          : ai.label;
  const stateTone =
    state === 'Necesita persona' || state === 'Pausado'
      ? 'font-semibold text-status-warning'
      : state === 'Contacto bloqueado'
        ? 'font-semibold text-status-danger'
        : state === 'Con una persona'
          ? 'font-semibold text-status-info'
          : 'text-text-muted';
  const about = [
    subtitle,
    props.channelLine ? `Línea ${props.channelLine.label}` : null,
    props.segment,
    props.assignedUserName ? `Asignada a ${props.assignedUserName}` : null,
    props.ratingStats
      ? `Calificación ${props.ratingStats.average.toLocaleString('es-AR', { maximumFractionDigits: 2 })} de 5 (${props.ratingStats.count})`
      : null,
    props.escalationReason ? `Motivo: ${props.escalationReason}` : null,
  ].filter((line): line is string => Boolean(line));
  const assignPanel = assigning ? (
    <ChatAssignPanel
      conversationId={props.conversationId}
      assignedUserId={props.assignedUserId}
      onAssigned={props.onConversation}
      onClose={() => setAssigning(false)}
    />
  ) : null;

  const href = canReadCustomers && props.relatedRecord?.name ? recordHref(props.relatedRecord) : null;
  const assignLabel = props.assignedUserName || 'Asignar';
  const assignTitle = props.assignedUserName ? `Asignada a ${props.assignedUserName}` : 'Asignar';

  return (
    <header
      className={`relative flex shrink-0 flex-col gap-1 border-b border-border-subtle bg-surface ${
        phone ? 'px-1 py-2' : 'px-2 py-1.5'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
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

        <span
          data-testid="thread-avatar"
          hidden={bare}
          className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm font-bold text-primary"
        >
          <span aria-hidden>{getInitials({ displayName: props.contactTitle, phoneNumber: '' })}</span>
          {channelIcon ? (
            // eslint-disable-next-line @next/next/no-img-element -- static brand SVG from /public
            <img
              src={channelIcon}
              alt=""
              width={14}
              height={14}
              className="absolute -bottom-0.5 -left-0.5 h-3.5 w-3.5 rounded-full ring-2 ring-surface"
            />
          ) : null}
          {phone ? null : (
          <span
            data-testid="status-dot"
            data-state={props.isClosed ? 'closed' : 'live'}
            title={props.isClosed ? 'Cerrada' : 'En curso'}
            className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-surface ${
              props.isClosed ? 'bg-text-muted' : 'bg-status-success'
            }`}
          />
          )}
        </span>

        <div className="min-w-0 flex-1">
          {renaming ? (
            <div className="flex items-center gap-1">
              <input
                autoFocus
                aria-label="Nombre del contacto"
                value={draft}
                maxLength={200}
                placeholder="Nombre que se muestra en la consola"
                onChange={(ev) => setDraft(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    saveRename();
                  } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    setRenaming(false);
                  }
                }}
                className={`min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-2 ${phone ? 'h-11 text-base' : 'h-8 text-sm'}`}
              />
              <button
                type="button"
                aria-label="Guardar nombre"
                title="Guardar nombre"
                disabled={rename.isPending || draft.trim() === ''}
                onClick={saveRename}
                className={iconButton}
              >
                <Check className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Cancelar"
                title="Cancelar"
                onClick={() => setRenaming(false)}
                className={iconButton}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              <h2
                tabIndex={-1}
                title={subtitle ? `${props.contactTitle} · ${subtitle}` : props.contactTitle}
                className={`min-w-0 text-base font-semibold leading-snug tracking-tight ${
                  phone ? 'line-clamp-3 break-words leading-5' : 'truncate'
                }`}
              >
                {props.contactTitle}
              </h2>
              {canRename && !phone ? (
                <button
                  type="button"
                  aria-label="Renombrar el contacto"
                  title="Renombrar el contacto"
                  onClick={startRename}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-alt"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          )}
          {phone ? (
            <p
              data-testid="thread-subtitle"
              title={state === 'Con una persona' ? 'El bot no responde' : undefined}
              className={`truncate text-sm leading-5 ${stateTone}`}
            >
              {state ?? subtitle}
            </p>
          ) : (
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            <span data-testid="thread-subtitle" className="truncate text-xs text-text-muted">
              {subtitle}
            </span>
            {props.channelLine ? (
              <span
                data-testid="line-badge"
                title={`Línea ${props.channelLine.label}`}
                className={`${CHIP} border-border-subtle bg-surface-alt text-text-main`}
              >
                {props.channelLine.label}
              </span>
            ) : null}
            {props.segment ? (
              <span data-testid="segment-chip" className={`${CHIP} border-primary bg-primary-soft text-text-main`}>
                {props.segment}
              </span>
            ) : null}
          </div>
          )}
        </div>

        <div hidden={bare} className={bare ? 'hidden' : 'flex shrink-0 items-center gap-1.5'}>
          {phone ? null : canTransfer ? (
            <div className="relative">
              <button
                type="button"
                data-testid="assignee-button"
                aria-label={assignTitle}
                aria-expanded={assigning}
                aria-haspopup="dialog"
                title={assignTitle}
                onClick={() => setAssigning((open) => !open)}
                className={`inline-flex ${touch} max-w-40 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2 text-xs font-semibold hover:bg-surface-alt`}
              >
                {props.assignedUserName ? (
                  <Avatar name={props.assignedUserName} photoUrl={assigneePhoto} size="xs" />
                ) : (
                  <User className="h-4 w-4 shrink-0" aria-hidden />
                )}
                <span className="truncate @max-[560px]:hidden">{assignLabel}</span>
              </button>
              {assignPanel}
            </div>
          ) : props.assignedUserName ? (
            <span
              data-testid="assignee-label"
              title={assignTitle}
              className={`inline-flex ${touch} max-w-40 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-alt px-2 text-xs font-semibold text-text-muted`}
            >
              <Avatar name={props.assignedUserName} photoUrl={assigneePhoto} size="xs" />
              <span className="truncate @max-[560px]:hidden">{props.assignedUserName}</span>
            </span>
          ) : null}
          {/* It stays while a return is in flight: it holds its own failure. */}
          {phone && props.controlInComposer && !props.controlPending ? null : (
          <HitlControlButton
            words={phone ? props.contactTitle.length <= WORDS_FIT : undefined}
            conversationId={props.conversationId}
            isHumanInTheLoop={props.isHumanInTheLoop}
            lastMessageDate={props.latestActivity}
            onHitlChange={props.onHitlChange}
            onPendingChange={props.onHitlPendingChange}
            onConversation={props.onConversation}
            busy={props.controlPending}
          />
          )}
          {phone ? null : (
          <button
            type="button"
            aria-label="Refrescar la conversación"
            title="Refrescar la conversación"
            disabled={refreshing || !props.onRefresh}
            onClick={() => void refresh()}
            className={iconButton}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
          </button>
          )}
          {!phone && callHref ? (
            <a
              href={callHref}
              aria-label="Llamar"
              title="Llamar"
              className={iconButton}
            >
              <Phone className="h-4 w-4" aria-hidden />
            </a>
          ) : null}
          {!phone && whatsAppHref ? (
            <a
              href={whatsAppHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Llamar por WhatsApp a ${props.contactTitle}`}
              title="WhatsApp"
              className={iconButton}
            >
              <Phone className="h-4 w-4" aria-hidden />
            </a>
          ) : null}
          <div className="relative">
          {phone ? assignPanel : null}
          <ChatThreadMenu
            extras={menuExtras}
            info={phone ? about : undefined}
            conversationId={props.conversationId}
            blocked={contactBlocked}
            heading={props.contactTitle}
            isClosed={props.isClosed}
            onToggleClosed={canClose ? () => run(props.isClosed ? 'reopen' : 'close') : undefined}
            onDiscard={canDismiss && props.needsHumanIntervention ? () => run('discard') : undefined}
            recordHref={href}
            folderId={props.folderId ?? null}
            onFile={canRename ? fileInto : undefined}
            busy={action.isPending || file.isPending}
          />
          </div>
        </div>
      </div>

      {phone ? null : (
      <div data-testid="status-strip" className="flex min-w-0 flex-wrap items-center gap-1.5">
        {props.needsHumanIntervention ? (
          <span className={`${CHIP} border-status-warning bg-status-warning-soft text-status-warning`}>
            Necesita persona
          </span>
        ) : null}
        {holdsControl ? (
          <span className={`${CHIP} border-primary bg-primary-soft text-text-main`}>Tenés el control</span>
        ) : null}
        {props.isClosed ? (
          <span className={`${CHIP} border-border-subtle bg-surface-alt text-text-muted`}>Cerrada</span>
        ) : null}
        {contactBlocked ? (
          <span className={`${CHIP} border-status-danger text-status-danger`}>Contacto bloqueado</span>
        ) : null}
        <span
          data-testid="ai-state"
          title={aiState === 'human' ? 'El bot no responde' : undefined}
          className={`${CHIP} ${ai.tone}`}
        >
          {ai.label}
        </span>
        {props.ratingStats ? <Stars stats={props.ratingStats} /> : null}
        {props.escalationReason ? (
          <span
            data-testid="escalation-reason"
            title={props.escalationReason}
            className={`${CHIP} min-w-0 max-w-full border-border-subtle bg-surface-alt text-text-main`}
          >
            <span className="truncate">Motivo: {props.escalationReason}</span>
          </span>
        ) : null}
      </div>
      )}

      {error ? (
        <p role="alert" className="rounded border border-status-danger bg-status-danger-soft px-2 py-1 text-xs text-status-danger">
          {error}
        </p>
      ) : null}

    </header>
  );
}
