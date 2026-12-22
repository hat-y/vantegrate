'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import type {
  VantiosConversationDetailDto,
  VantiosConversationTurnDto,
  VantiosTurnToolCallDto,
} from '@vantegrate/api-types';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { SetupBreadcrumbs } from '@/core/setup/components/SetupBreadcrumbs';
import type { ChatMessage, ConfirmState, ToolStep } from '../chatTypes';
import { MessageRow } from '../MessageRow';
import '../vantios.css';
import { AdminApiError, CONVERSATIONS_KEY, vantiosAdmin } from './adminClient';
import {
  REASON_LABELS,
  appLabel,
  formatCount,
  formatDateTime,
  formatSeconds,
  formatTokens,
  formatUsdMicro,
  hasError,
  initials,
  isMarkedDown,
  isProblem,
  prettyJson,
  readableResult,
} from './conversationsFormat';
import { btn, btnPrimary } from './ui';

/** A turn slower than this is flagged (artboard 05). */
const SLOW_MS = 8_000;
const noop = () => {};

const clock = (iso: string) =>
  new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));

const clockSeconds = (iso: string) =>
  new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));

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
      className="mt-1.5 flex items-center gap-0.5"
    >
      <span className={`grid h-7 w-7 place-items-center rounded-lg ${up ? 'bg-primary-soft text-primary' : 'text-text-muted'}`}>
        <ThumbsUp size={14} aria-hidden="true" />
      </span>
      <span
        className={`grid h-7 w-7 place-items-center rounded-lg ${up ? 'text-text-muted' : 'bg-status-danger-soft text-status-danger'}`}
      >
        <ThumbsDown size={14} aria-hidden="true" />
      </span>
    </div>
  );
}

// ---- Behind the scenes -----------------------------------------------------------------------

function Tip({ rows }: { rows: ReadonlyArray<readonly [string, React.ReactNode]> }) {
  return (
    <span
      role="tooltip"
      className="absolute left-0 top-full z-20 mt-1.5 hidden w-max max-w-[300px] rounded-lg border border-border-strong bg-surface p-2 text-left text-xs font-normal text-text-main shadow-lg group-focus-within:block group-hover:block"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-0.5">
        {rows.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-text-muted">{k}</dt>
            <dd className="m-0 text-right tabular-nums">{v}</dd>
          </React.Fragment>
        ))}
      </dl>
    </span>
  );
}

function tokensRows(turn: VantiosConversationTurnDto) {
  return [
    ['Modelo', <span key="m" className="font-mono">{turn.model ?? '–'}</span>],
    ['Tokens de entrada', formatTokens(turn.tokensIn)],
    ['Tokens de salida', formatTokens(turn.tokensOut)],
    ['Primer token', turn.ttftMs != null ? formatSeconds(turn.ttftMs) : '–'],
    ['Tiempo total', turn.totalMs != null ? formatSeconds(turn.totalMs) : '–'],
    ['Costo', formatUsdMicro(turn.costMicroUsd)],
  ] as const;
}

function Consumption({ turn, text }: { turn: VantiosConversationTurnDto; text?: string }) {
  const err = hasError(turn);
  const slow = (turn.totalMs ?? 0) > SLOW_MS;
  const tone = err ? 'font-semibold text-status-danger' : slow ? 'font-semibold text-status-warning' : 'text-text-muted';
  const Icon = err || slow ? AlertCircle : Clock;
  return (
    <span
      tabIndex={0}
      className={`group relative inline-flex cursor-help items-center gap-1 rounded text-xs tabular-nums ${tone}`}
    >
      <Icon size={12} aria-hidden="true" />
      {text ?? `${turn.totalMs != null ? formatSeconds(turn.totalMs) : '–'} · ${formatUsdMicro(turn.costMicroUsd)}`}
      <Tip rows={tokensRows(turn)} />
    </span>
  );
}

const preClass =
  'max-h-40 w-full min-w-0 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-border-strong bg-surface-alt px-2.5 py-2 font-mono text-xs leading-[18px] text-text-main';

function CallData({ call, turn }: { call: VantiosTurnToolCallDto; turn: VantiosConversationTurnDto }) {
  const action = call.pendingActionId && turn.pendingAction?.id === call.pendingActionId ? turn.pendingAction : null;
  const recorded = call.arguments != null;
  const status = (action?.status as string | undefined) ?? '';
  const audit: [string, string][] = action
    ? [
        ['Acción', action.tool],
        ['Estado', status === 'confirmed' ? 'Confirmada' : status === 'rejected' ? 'Rechazada' : status === 'expired' ? 'Venció' : 'Sin decidir'],
        ['Propuesta', clockSeconds(action.proposedAt)],
        ...(action.decidedAt ? ([['Decidida', clockSeconds(action.decidedAt)]] as [string, string][]) : []),
        ...(action.waitMs != null ? ([['Espera', formatSeconds(action.waitMs)]] as [string, string][]) : []),
        ...(action.decidedBy ? ([['Decidió', `${action.decidedBy} (persona, no el modelo)`]] as [string, string][]) : []),
      ]
    : [];
  return (
    <details className="group/data mt-1 min-w-0">
      <summary className="inline-flex w-max max-w-full cursor-pointer list-none items-center gap-1.5 rounded text-xs font-medium text-primary [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} aria-hidden="true" className="transition-transform group-open/data:rotate-90" />
        Ver datos
      </summary>
      <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        <div className="min-w-0">
          <h4 className="mb-1 text-xs font-semibold text-text-muted">{action ? 'Argumentos propuestos' : 'Argumentos'}</h4>
          {recorded ? (
            <pre tabIndex={0} aria-label={`Argumentos de ${call.tool}`} className={preClass}>
              {prettyJson(call.arguments)}
            </pre>
          ) : (
            <p className="text-xs text-text-muted">No se guardaron: la conversación es anterior a este registro.</p>
          )}
        </div>
        {call.result != null ? (
          <div>
            <h4 className="mb-1 text-xs font-semibold text-text-muted">Resultado</h4>
            <pre tabIndex={0} aria-label={`Resultado de ${call.tool}`} className={preClass}>
              {readableResult(call.result)}
            </pre>
            {call.resultTruncated ? (
              <p className="mt-1 text-xs italic text-text-muted">Se guardó recortado: el resultado completo era más largo.</p>
            ) : null}
          </div>
        ) : null}
        {audit.length > 0 ? (
          <div>
            <h4 className="mb-1 text-xs font-semibold text-text-muted">Auditoría</h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 text-xs">
              {audit.map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt className="text-text-muted">{k}</dt>
                  <dd className="m-0 [overflow-wrap:anywhere]">{v}</dd>
                </React.Fragment>
              ))}
            </dl>
          </div>
        ) : null}
      </div>
    </details>
  );
}

const bulletTone = {
  ok: 'bg-status-success',
  warn: 'bg-status-warning',
  err: 'bg-status-danger',
  act: 'bg-primary',
} as const;

function Bullet({ tone }: { tone: keyof typeof bulletTone }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 grid h-4 w-4 flex-none place-items-center rounded-full text-surface ${bulletTone[tone]}`}
    >
      {tone === 'err' || tone === 'warn' ? (
        <AlertCircle size={10} strokeWidth={3} />
      ) : tone === 'act' ? (
        <ShieldCheck size={10} strokeWidth={3} />
      ) : (
        <Check size={10} strokeWidth={3} />
      )}
    </span>
  );
}

function BehindBlock({ turn }: { turn: VantiosConversationTurnDto }) {
  const err = hasError(turn);
  const down = isMarkedDown(turn);
  const calls = turn.toolCalls;
  if (calls.length === 0 && !err && !down) {
    return (
      <Consumption
        turn={turn}
        text={`Respondió sin usar herramientas · ${turn.totalMs != null ? formatSeconds(turn.totalMs) : '–'}`}
      />
    );
  }
  const where = [turn.context.app, turn.context.tab, turn.context.record].filter(Boolean).join(' › ');
  const reason = turn.feedback?.reason ? REASON_LABELS[turn.feedback.reason as string] : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-[11px] leading-4 text-text-muted">
        <h3 className="flex-none text-xs font-semibold text-text-main">Turno {turn.n}</h3>
        <span className="min-w-0 flex-1 truncate">{where}</span>
        {err ? (
          <span className="inline-flex flex-none items-center gap-1 rounded-full bg-status-danger-soft px-1.5 text-[11px] font-semibold text-status-danger">
            <AlertCircle size={12} aria-hidden="true" />
            Error
          </span>
        ) : null}
        {down ? (
          <span className="inline-flex flex-none items-center gap-1 rounded-full bg-status-warning-soft px-1.5 text-[11px] font-semibold text-status-warning">
            <ThumbsDown size={12} aria-hidden="true" />
            {reason ?? 'Marcada'}
          </span>
        ) : null}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {calls.map((call) => {
          const action = !!call.pendingActionId;
          const failed = (call.status as string) === 'error';
          const tone = action ? 'act' : failed ? 'err' : 'ok';
          const decided = action && turn.pendingAction ? (turn.pendingAction.status as string) : '';
          const summary = action
            ? decided === 'confirmed'
              ? `la persona confirmó ${turn.pendingAction?.decidedAt ? clock(turn.pendingAction.decidedAt) : ''} · auditado`
              : decided === 'rejected'
                ? 'la persona la canceló'
                : 'sin confirmar'
            : call.summary;
          return (
            <li key={call.callId} className="flex items-start gap-2">
              <Bullet tone={tone} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-1.5 text-[13px] leading-5">
                  <span className="font-semibold">{call.label}</span>
                  <code className="rounded bg-surface-alt px-1.5 font-mono text-[11px] font-semibold leading-4 text-text-main">
                    {call.tool}
                  </code>
                  <span aria-hidden="true" className="text-text-muted">
                    →
                  </span>
                  <span className={failed ? 'font-semibold text-status-danger' : ''}>{summary}</span>
                </div>
                <CallData call={call} turn={turn} />
              </div>
            </li>
          );
        })}
        {err ? (
          <li className="flex items-start gap-2">
            <Bullet tone="err" />
            <div className="text-[13px] leading-5">
              <span className="font-semibold">Respuesta del modelo</span>{' '}
              <span aria-hidden="true" className="text-text-muted">
                →
              </span>{' '}
              <span className="font-semibold text-status-danger">error: {turn.errorCode}</span>
            </div>
          </li>
        ) : null}
      </ul>
      {err ? (
        <div className="rounded-r-lg border-l-[3px] border-status-danger bg-status-danger-soft px-2.5 py-2 text-xs leading-4 text-text-main">
          <b className="block text-[11px] font-semibold uppercase tracking-wide text-status-danger">Qué pasó</b>
          {turn.errorMessage ?? 'La respuesta terminó con un error.'}
          {turn.partial ? ' La persona vio una respuesta cortada.' : ''}
        </div>
      ) : null}
      {down && turn.feedback?.comment ? (
        <p className="text-xs leading-4 text-text-muted">La persona marcó 👎: «{turn.feedback.comment}»</p>
      ) : null}
      <div className="pt-0.5">
        <Consumption turn={turn} />
      </div>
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

const Dot = () => <span aria-hidden="true" className="h-[3px] w-[3px] flex-none rounded-full bg-border-strong" />;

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
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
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
  const turns = conversation.turns;
  const problems = turns.filter(isProblem).length;
  const shown = onlyProblems ? turns.filter(isProblem) : turns;
  const t = conversation.totals;
  const when = formatDateTime(conversation.createdAt);
  const title = conversation.title || 'Sin título';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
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
          <h1 className="truncate font-display text-base font-semibold text-primary" title={title}>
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

      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[13px] leading-5 text-text-muted">
        <span className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="grid h-6 w-6 place-items-center rounded-full border border-primary-soft bg-primary-soft text-[11px] font-bold text-primary"
          >
            {initials(person)}
          </span>
          <b className="font-semibold text-text-main">{person}</b>
        </span>
        {conversation.appSlug ? (
          <span className="rounded border border-border-strong bg-surface px-1.5 text-xs font-semibold text-text-main">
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
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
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
        className="max-h-[calc(100dvh-15rem)] min-h-[24rem] overflow-y-auto overscroll-contain rounded-xl border border-border-subtle bg-surface shadow-sm"
      >
        <div className="sticky top-0 z-10 grid grid-cols-1 border-b border-border-subtle bg-surface lg:grid-cols-[minmax(0,1fr)_27.5rem]">
          <div className="min-w-0 px-4 py-2.5">
            <h2 className="text-sm font-semibold text-text-main">Lo que pasó por detrás</h2>
            <p className="truncate text-xs text-text-muted">Lo que la persona no vio · cada bloque va con su turno</p>
          </div>
          <div className="hidden min-w-0 border-l border-border-subtle px-4 py-2.5 lg:block">
            <h2 className="text-sm font-semibold text-text-main">VantiOS</h2>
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
                className={`min-w-0 px-4 py-2.5 ${on ? 'shadow-[inset_3px_0_0_0_var(--color-primary)]' : ''}`}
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
                className="flex min-w-0 flex-col gap-2 border-t border-border-subtle px-4 pb-3.5 pt-0.5 text-sm leading-5 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary lg:border-l lg:border-t-0"
              >
                <div className="mt-2 flex items-center justify-center gap-1.5 text-[11px] font-medium leading-4 tabular-nums text-text-muted">
                  <span className="h-px flex-1 bg-border-subtle" />
                  <span className="px-1">{clock(turn.askedAt)}</span>
                  {hasError(turn) ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-status-danger-soft px-1.5 font-semibold text-status-danger">
                      <AlertCircle size={10} aria-hidden="true" />
                      Error
                    </span>
                  ) : null}
                  {isMarkedDown(turn) ? (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-status-warning-soft px-1.5 font-semibold text-status-warning">
                      <ThumbsDown size={10} aria-hidden="true" />
                      Marcada
                    </span>
                  ) : null}
                  <span className="h-px flex-1 bg-border-subtle" />
                </div>
                <MessageRow message={user} username={person} showSteps onResume={noop} onDecide={noop} />
                {turn.answer || turn.toolCalls.length > 0 || hasError(turn) ? (
                  <MessageRow message={assistant} username={person} showSteps onResume={noop} onDecide={noop} />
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
        description="Es la conversación completa en texto plano, lista para pegársela al agente: una sección por turno con la pregunta, las herramientas, la respuesta, el modelo y la valoración. Queda registrado que exportaste esta conversación."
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
            className="max-h-[50dvh] min-h-32 overflow-auto whitespace-pre-wrap rounded-lg border border-border-strong bg-surface-alt px-3 py-2.5 font-mono text-xs leading-[18px] text-text-main [overflow-wrap:anywhere]"
          >
            {modal.text}
          </pre>
        )}
      </Modal>
    </div>
  );
}
