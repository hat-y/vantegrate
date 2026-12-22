'use client';

import React from 'react';
import { AlertCircle, Check, ChevronRight, Clock, ShieldCheck, ThumbsDown } from 'lucide-react';
import type { VantiosConversationTurnDto, VantiosTurnToolCallDto } from '@vantegrate/api-types';
import {
  REASON_LABELS,
  formatSeconds,
  formatTokens,
  formatUsdMicro,
  hasError,
  isMarkedDown,
  prettyJson,
  readableResult,
} from './conversationsFormat';

/** A turn slower than this is flagged (artboard 05). */
const SLOW_MS = 8_000;

export const clock = (iso: string) =>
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

export function Tip({ rows }: { rows: ReadonlyArray<readonly [string, React.ReactNode]> }) {
  return (
    <span
      role="tooltip"
      className="absolute left-0 top-full z-20 mt-2 hidden w-max max-w-[300px] rounded-lg border border-border-strong bg-surface p-2 text-left text-xs font-normal text-text-main shadow-lg group-focus-within:block group-hover:block"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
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
  'max-h-40 w-full min-w-0 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-border-strong bg-surface-alt px-3 py-2 font-mono text-xs text-text-main';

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
      <summary className="inline-flex min-h-11 w-max max-w-full cursor-pointer list-none items-center gap-2 rounded text-xs font-semibold text-primary sm:min-h-6 [&::-webkit-details-marker]:hidden">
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
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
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

export function BehindBlock({ turn }: { turn: VantiosConversationTurnDto }) {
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
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-text-muted">
        <h3 className="flex-none text-xs font-semibold text-text-main">Turno {turn.n}</h3>
        <span className="min-w-0 flex-1 truncate">{where}</span>
        {err ? (
          <span className="inline-flex flex-none items-center gap-1 rounded-full bg-status-danger-soft px-2 text-xs font-semibold text-status-danger">
            <AlertCircle size={12} aria-hidden="true" />
            Error
          </span>
        ) : null}
        {down ? (
          <span className="inline-flex flex-none items-center gap-1 rounded-full bg-status-warning-soft px-2 text-xs font-semibold text-status-warning">
            <ThumbsDown size={12} aria-hidden="true" />
            {reason ?? 'Marcada'}
          </span>
        ) : null}
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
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
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-semibold">{call.label}</span>
                  <code className="rounded bg-surface-alt px-2 font-mono text-xs font-semibold text-text-main">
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
            <div className="text-sm">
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
        <div className="rounded-r-lg border-l-4 border-status-danger bg-status-danger-soft px-3 py-2 text-xs text-text-main">
          <b className="block text-xs font-semibold uppercase tracking-wide text-status-danger">Qué pasó</b>
          {turn.errorMessage ?? 'La respuesta terminó con un error.'}
          {turn.partial ? ' La persona vio una respuesta cortada.' : ''}
        </div>
      ) : null}
      {down && turn.feedback?.comment ? (
        <p className="text-xs text-text-muted">La persona marcó 👎: «{turn.feedback.comment}»</p>
      ) : null}
      <div className="pt-0.5">
        <Consumption turn={turn} />
      </div>
    </div>
  );
}
