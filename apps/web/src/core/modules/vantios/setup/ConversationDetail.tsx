'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronRight,
  Copy,
  Eye,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type {
  VantiosConversationDetailDto,
  VantiosConversationTurnDto,
} from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { Avatar } from '@/core/components/ui/Avatar';
import { usersQuery } from '@/core/setup/queryKeys';
import { useToast } from '@/core/components/ui/Toast';
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import { PersonLink } from '@/core/setup/components/ui';
import type { ChatMessage, ConfirmState, ToolStep } from '../chatTypes';
import { MessageRow } from '../MessageRow';
import '../vantios.css';
import './conversationReplay.css';
import { AdminApiError, CONVERSATIONS_KEY, vantiosAdmin } from './adminClient';
import { BehindBlock, Tip, clock } from './ConversationBehind';
import {
  REASON_LABELS,
  appLabel,
  formatCount,
  formatDateTime,
  formatSeconds,
  formatTokens,
  formatUsdMicro,
  hasError,
  isMarkedDown,
  isProblem,
} from './conversationsFormat';
import { btn, btnPrimary } from './ui';

const noop = () => {};

/** Copies text: the Clipboard API first, a hidden textarea when the browser refuses it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Falls through to the textarea.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

// ---- Chat side: the same rows the person saw -------------------------------------------------

function stepsOf(turn: VantiosConversationTurnDto): ToolStep[] {
  return turn.toolCalls.map((c) => ({
    callId: c.callId,
    tool: c.tool,
    label: c.label,
    status: (c.status as string) === 'error' ? 'error' : 'ok',
    durationMs: c.durationMs,
    summary: c.summary,
  }));
}

function confirmOf(turn: VantiosConversationTurnDto): ChatMessage['confirm'] {
  const action = turn.pendingAction;
  if (!action) return null;
  const status = action.status as string;
  let state: ConfirmState;
  if (status === 'confirmed') state = { kind: 'confirmed', at: action.decidedAt ?? action.proposedAt };
  else if (status === 'rejected') state = { kind: 'rejected' };
  else if (status === 'expired') state = { kind: 'gone', message: 'Venció sin que nadie la confirmara.' };
  else state = { kind: 'gone', message: 'Nadie la confirmó ni la canceló.' };
  return { actionId: action.id, tool: action.tool, title: action.title, summary: action.summary, state };
}

function chatMessages(turn: VantiosConversationTurnDto) {
  const user: ChatMessage = {
    id: turn.questionMessageId,
    role: 'user',
    content: turn.question,
    steps: [],
    streaming: false,
    stopped: false,
    error: null,
    confirm: null,
  };
  const error = hasError(turn)
    ? { code: turn.errorCode ?? 'error', message: turn.errorMessage ?? 'La respuesta terminó con un error.', retryable: false }
    : null;
  const assistant: ChatMessage = {
    id: turn.answerMessageId ?? `${turn.questionMessageId}-answer`,
    role: 'assistant',
    content: turn.answer ?? '',
    steps: stepsOf(turn),
    streaming: false,
    stopped: false,
    error,
    confirm: confirmOf(turn),
  };
  return { user, assistant };
}

function Thumbs({ turn }: { turn: VantiosConversationTurnDto }) {
  const rating = turn.feedback?.rating as string | undefined;
  if (!rating) return null;
  const up = rating === 'up';
  const reason = turn.feedback?.reason ? REASON_LABELS[turn.feedback.reason as string] : null;
  return (
    <div
      role="img"
      aria-label={`${up ? 'Marcó la respuesta como buena' : 'Marcó la respuesta como mala'}${reason ? `: ${reason}` : ''}`}
      className="mt-2 flex items-center gap-0.5"
    >
      <span className={`grid h-8 w-8 place-items-center rounded-lg ${up ? 'bg-primary-soft text-primary' : 'text-text-muted'}`}>
        <ThumbsUp size={14} aria-hidden="true" />
      </span>
      <span
        className={`grid h-8 w-8 place-items-center rounded-lg ${up ? 'text-text-muted' : 'bg-status-danger-soft text-status-danger'}`}
      >
        <ThumbsDown size={14} aria-hidden="true" />
      </span>
    </div>
  );
}

// ---- Page --------------------------------------------------------------------------------------

function Tot({ label, children, bad = false, tip }: { label: string; children: React.ReactNode; bad?: boolean; tip?: React.ReactNode }) {
  return (
    <span tabIndex={tip ? 0 : undefined} className={`group relative inline-flex items-center gap-1 ${tip ? 'cursor-help' : ''} ${bad ? 'text-status-danger' : ''}`}>
      {label} <b className={`tabular-nums ${bad ? 'text-status-danger' : 'text-text-main'}`}>{children}</b>
      {tip}
    </span>
  );
}

const Dot = () => <span aria-hidden="true" className="h-1 w-1 flex-none rounded-full bg-border-strong" />;

export function ConversationDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { toast } = useToast();
  const [selected, setSelected] = useState(0);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [status, setStatus] = useState('');
  const [modal, setModal] = useState<{ open: boolean; text: string | null; error: string | null }>({
    open: false,
    text: null,
    error: null,
  });

  // Each opening is audited by the server, so it is read again every time (no cache, no refocus).
  const query = useQuery<VantiosConversationDetailDto>({
    queryKey: [...CONVERSATIONS_KEY, 'detail', id],
    queryFn: () => vantiosAdmin.getConversation(id),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const conversation = query.data;
  // The conversation names the person by id: their photo comes with the users of Setup.
  const people = useQuery(usersQuery);

  // Esc goes back to the list, unless the text dialog is open (it closes first).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || modal.open) return;
      event.preventDefault();
      onBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onBack, modal.open]);

  const exportText = useCallback(() => vantiosAdmin.exportConversation(id), [id]);

  const copyAnalysis = useCallback(
    async (known?: string | null) => {
      let text = known ?? null;
      if (text === null) {
        try {
          text = await exportText();
        } catch (error) {
          const message = userMessage(error, 'No se pudo preparar el texto. Intentá de nuevo.');
          toast({ title: 'No se pudo copiar', description: message, type: 'error' });
          setStatus('No se pudo copiar.');
          return;
        }
      }
      const ok = await copyText(text);
      toast(
        ok
          ? { title: 'Copiado', description: 'Pegalo en el chat con el agente para analizarlo.', type: 'success' }
          : {
              title: 'No se pudo copiar',
              description: 'Usá «Ver texto» y copialo a mano.',
              type: 'error',
            },
      );
      setStatus(ok ? 'Conversación copiada para análisis.' : 'No se pudo copiar.');
    },
    [exportText, toast],
  );

  const viewText = useCallback(async () => {
    setModal({ open: true, text: null, error: null });
    try {
      setModal({ open: true, text: await exportText(), error: null });
    } catch (error) {
      setModal({ open: true, text: null, error: userMessage(error, 'No se pudo cargar el texto. Cerrá e intentá de nuevo.') });
    }
  }, [exportText]);

  if (query.isPending) {
    return <p className="text-sm text-text-muted">Abriendo la conversación…</p>;
  }
  if (query.isError || !conversation) {
    const notFound = query.error instanceof AdminApiError && query.error.status === 404;
    const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
    return (
      <div className="space-y-3">
        <button type="button" className={btn} onClick={onBack}>
          Volver
        </button>
        <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          {notFound
            ? 'Esta conversación ya no existe: la persona la borró o venció su retención.'
            : forbidden
              ? 'No tenés permiso para ver esta conversación.'
              : userMessage(query.error, 'No se pudo abrir la conversación.')}
        </p>
        {notFound || forbidden ? null : (
          <button type="button" className={btnPrimary} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        )}
      </div>
    );
  }

  const person = conversation.personName;
  const photoUrl = people.data?.find((u) => u.id === conversation.personId)?.photoUrl;
  const turns = conversation.turns;
  const problems = turns.filter(isProblem).length;
  const shown = onlyProblems ? turns.filter(isProblem) : turns;
  const t = conversation.totals;
  const when = formatDateTime(conversation.createdAt);
  const title = conversation.title || 'Sin título';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btn} onClick={onBack} aria-label="Volver a la lista de conversaciones (Esc)">
          <ChevronRight size={14} aria-hidden="true" className="rotate-180" />
          Volver
        </button>
        <div className="min-w-0 flex-1">
          <SetupBreadcrumbs
            crumbs={[
              { label: 'Configuración', href: '/setup' },
              { label: 'VantiOS' },
              { label: 'Conversaciones' },
            ]}
          />
          <h1 className="max-w-[48ch] truncate font-display text-base font-semibold text-primary" title={title}>
            {title}
          </h1>
        </div>
        <div className="flex flex-none items-center gap-2">
          <button type="button" className={btnPrimary} onClick={() => void copyAnalysis()}>
            <Copy size={14} aria-hidden="true" />
            Copiar para análisis
          </button>
          <button type="button" className={btn} aria-haspopup="dialog" onClick={() => void viewText()}>
            Ver texto
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-text-muted">
        <span className="inline-flex min-w-0 max-w-full items-center gap-2">
          <Avatar name={person} photoUrl={photoUrl} size="xs" />
          <span className="min-w-0 font-semibold">
            <PersonLink id={conversation.personId} name={person} />
          </span>
        </span>
        {conversation.appSlug ? (
          <span className="rounded border border-border-strong bg-surface px-2 text-xs font-semibold text-text-main">
            {appLabel(conversation.appSlug)}
          </span>
        ) : null}
        <Dot />
        <span>{when}</span>
        <Dot />
        <Tot
          label="Costo total"
          tip={
            <Tip
              rows={[
                ['Tokens de entrada', formatTokens(t.tokensIn)],
                ['Tokens de salida', formatTokens(t.tokensOut)],
              ]}
            />
          }
        >
          {formatUsdMicro(t.costMicroUsd)}
        </Tot>
        <Dot />
        <Tot label="Tiempo total">{formatSeconds(t.totalMs)}</Tot>
        <Dot />
        <Tot label="Errores" bad={t.errors > 0}>
          {formatCount(t.errors)}
        </Tot>
        <Dot />
        <span
          className="inline-flex items-center gap-1"
          aria-label={`${t.feedbackUp} valoraciones buenas y ${t.feedbackDown} malas`}
          title="Valoraciones de la persona"
        >
          <ThumbsUp size={14} aria-hidden="true" />
          <b className="tabular-nums text-text-main">{t.feedbackUp}</b>
          <ThumbsDown size={14} aria-hidden="true" />
          <b className="tabular-nums text-text-main">{t.feedbackDown}</b>
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={onlyProblems}
          onClick={() => {
            setOnlyProblems(!onlyProblems);
            setStatus(onlyProblems ? 'Mostrando todos los turnos.' : 'Mostrando solo turnos con problema.');
          }}
          className={`inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-xs sm:min-h-9 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
            onlyProblems
              ? 'border-primary bg-primary-soft text-primary'
              : 'border-border-strong bg-surface text-text-main hover:bg-surface-alt'
          }`}
        >
          <AlertCircle size={14} aria-hidden="true" />
          Solo con problema
          <span className="font-normal">
            {' '}
            · {onlyProblems ? `${shown.length} de ${turns.length}` : problems}
          </span>
        </button>
        <span
          className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted"
          title="Cada apertura de una conversación ajena queda en el registro de auditoría"
        >
          <Eye size={12} aria-hidden="true" />
          Apertura registrada
        </span>
      </div>
      <p className="sr-only" role="status" aria-live="polite" data-testid="conversation-status">
        {status}
      </p>

      <section
        aria-label="Chat y lo que pasó por detrás"
        data-setup-box=""
        data-chat-replay=""
        className="max-h-[calc(100dvh-15rem)] min-h-[24rem] overflow-y-auto overscroll-contain rounded-xl border border-border-subtle bg-surface shadow-sm"
      >
        <div className="sticky top-0 z-10 grid grid-cols-1 border-b border-border-subtle bg-surface lg:grid-cols-[minmax(0,1fr)_27.5rem]">
          <div className="min-w-0 px-4 py-2 sm:px-5">
            <h2 className="text-sm font-semibold text-primary">Lo que pasó por detrás</h2>
            <p className="truncate text-xs text-text-muted">Lo que la persona no vio · cada bloque va con su turno</p>
          </div>
          <div className="hidden min-w-0 border-l border-border-subtle px-4 py-2 lg:block">
            <h2 className="text-sm font-semibold text-primary">VantiOS</h2>
            <p className="truncate text-xs text-text-muted">
              Como lo vio {person.split(' ')[0]} · {appLabel(conversation.appSlug) || 'VantegrateOS'}
            </p>
          </div>
        </div>
        {shown.length === 0 ? (
          <p className="p-6 text-center text-sm text-text-muted">Esta conversación no tiene turnos con problema.</p>
        ) : null}
        {shown.map((turn) => {
          const on = selected === turn.n;
          const { user, assistant } = chatMessages(turn);
          return (
            <div
              key={turn.n}
              data-testid="conversation-turn"
              data-turn={turn.n}
              data-selected={on ? 'true' : undefined}
              onClick={() => setSelected(turn.n)}
              className={`grid cursor-pointer grid-cols-1 border-b border-border-subtle last:border-b-0 lg:grid-cols-[minmax(0,1fr)_27.5rem] ${
                on ? 'bg-primary-soft' : 'hover:bg-surface-alt'
              }`}
            >
              <aside
                aria-label={`Lo que pasó por detrás en el turno ${turn.n}`}
                className={`min-w-0 px-4 py-2 sm:px-5 ${on ? 'shadow-[inset_3px_0_0_0_var(--color-primary)]' : ''}`}
              >
                <BehindBlock turn={turn} />
              </aside>
              <article
                tabIndex={0}
                aria-label={`Turno ${turn.n}: ${turn.question}`}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setSelected(turn.n);
                  }
                }}
                className="flex min-w-0 flex-col gap-2 border-t border-border-subtle px-4 pb-4 pt-0.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary lg:border-l lg:border-t-0"
              >
                <div className="mt-2 flex items-center justify-center gap-2 text-xs tabular-nums text-text-muted">
                  <span className="h-px flex-1 bg-border-subtle" />
                  <span className="px-1">{clock(turn.askedAt)}</span>
                  {hasError(turn) ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-status-danger-soft px-2 font-semibold text-status-danger">
                      <AlertCircle size={10} aria-hidden="true" />
                      Error
                    </span>
                  ) : null}
                  {isMarkedDown(turn) ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-status-warning-soft px-2 font-semibold text-status-warning">
                      <ThumbsDown size={10} aria-hidden="true" />
                      Marcada
                    </span>
                  ) : null}
                  <span className="h-px flex-1 bg-border-subtle" />
                </div>
                <MessageRow staticMark message={user} username={person} avatarUrl={photoUrl} showSteps onResume={noop} onDecide={noop} />
                {turn.answer || turn.toolCalls.length > 0 || hasError(turn) ? (
                  <MessageRow staticMark message={assistant} username={person} avatarUrl={photoUrl} showSteps onResume={noop} onDecide={noop} />
                ) : (
                  <p className="text-xs text-text-muted">No hubo respuesta.</p>
                )}
                <Thumbs turn={turn} />
              </article>
            </div>
          );
        })}
      </section>

      <Modal
        open={modal.open}
        onClose={() => setModal({ open: false, text: null, error: null })}
        title="Texto para analizar"
        description={<span className="block max-w-[56ch]">Es la conversación completa en texto plano, lista para pegársela al agente: una sección por turno con la pregunta, las herramientas, la respuesta, el modelo y la valoración. Queda registrado que exportaste esta conversación.</span>}
        size="lg"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} onClick={() => setModal({ open: false, text: null, error: null })}>
              Cerrar
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={modal.text === null}
              onClick={() => void copyAnalysis(modal.text)}
            >
              <Copy size={14} aria-hidden="true" />
              Copiar para análisis
            </button>
          </div>
        }
      >
        {modal.error ? (
          <p role="alert" className="text-sm text-status-danger">
            {modal.error}
          </p>
        ) : modal.text === null ? (
          <p className="text-sm text-text-muted">Preparando el texto…</p>
        ) : (
          <pre
            tabIndex={0}
            aria-label="Texto exportado"
            className="max-h-[50dvh] min-h-32 max-w-[65ch] overflow-auto whitespace-pre-wrap rounded-lg border border-border-strong bg-surface-alt px-3 py-2 font-mono text-xs text-text-main [overflow-wrap:anywhere]"
          >
            {modal.text}
          </pre>
        )}
      </Modal>
    </div>
  );
}
