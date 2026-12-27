'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { memo, useState } from 'react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  FileText,
  MessageSquare,
  Mic,
  Package,
  Paperclip,
  ShieldCheck,
  ShoppingBag,
  Tag,
  User,
  Users,
  X,
} from 'lucide-react';
import type { VantiosVisualReportDto } from '@vantegrate/api-types';
import { formatSize } from './attachments';
import { keepAmounts, ProposalCard } from './ProposalCard';
import type { ChatFeedback, ChatMessage, PendingConfirm, ToolStep } from './chatTypes';
import { FeedbackControl } from './FeedbackControl';
import { Avatar } from '@/core/components/ui/Avatar';
import { VantiosMark } from './parts';
import { VantiosLogo } from './VantiosLogo';
import { reportSavedKey } from './savedArtifacts';
import { VisualReportCard } from './VisualReportCard';
import { formatClock } from './voice';

type EntityChipKind =
  | 'document'
  | 'conversation'
  | 'order'
  | 'customer'
  | 'product'
  | 'category'
  | 'user';

function classifyInternalChip(href: string): EntityChipKind | null {
  if (!href.startsWith('/') || href.startsWith('//')) return null;
  if (/^\/arconte\/documentos\/[^/?#]+/.test(href)) return 'document';
  if (/^\/(sellium\/chat-console|arconte\/consola)\/[^/?#]+/.test(href)) return 'conversation';
  if (/^\/sellium\/orders\/[^/?#]+/.test(href)) return 'order';
  if (/^\/sellium\/customers\/[^/?#]+/.test(href)) return 'customer';
  if (/^\/sellium\/products\/[^/?#]+/.test(href)) return 'product';
  if (/^\/sellium\/categories\/[^/?#]+/.test(href)) return 'category';
  if (/^\/setup\/administracion\/users(\?|$|\/)/.test(href)) return 'user';
  return null;
}

function EntityChipIcon({ kind }: { kind: EntityChipKind }) {
  switch (kind) {
    case 'document':
      return <FileText size={13} aria-hidden="true" />;
    case 'conversation':
      return <MessageSquare size={13} aria-hidden="true" />;
    case 'order':
      return <ShoppingBag size={13} aria-hidden="true" />;
    case 'customer':
      return <User size={13} aria-hidden="true" />;
    case 'product':
      return <Package size={13} aria-hidden="true" />;
    case 'category':
      return <Tag size={13} aria-hidden="true" />;
    case 'user':
      return <Users size={13} aria-hidden="true" />;
  }
}

function MarkdownLink({
  href,
  children,
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
  if (!href) {
    return <span>{children}</span>;
  }
  if (href.startsWith('/') && !href.startsWith('//')) {
    const chipKind = classifyInternalChip(href);
    if (chipKind) {
      return (
        <Link href={href} className="vantios-entity-chip" data-kind={chipKind}>
          <EntityChipIcon kind={chipKind} />
          <span>{children}</span>
          <ArrowUpRight size={12} className="vantios-entity-arrow" aria-hidden="true" />
        </Link>
      );
    }
    return (
      <Link href={href} className="vantios-link">
        {children}
      </Link>
    );
  }
  if (href.startsWith('http://') || href.startsWith('https://')) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="vantios-link">
        {children}
      </a>
    );
  }
  return <span>{children}</span>;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

function StepIcon({ status }: { status: ToolStep['status'] }) {
  if (status === 'running') return <span className="vantios-spin" aria-hidden="true" />;
  if (status === 'ok') {
    return (
      <span className="vantios-ok" aria-hidden="true">
        <Check size={10} strokeWidth={3} />
      </span>
    );
  }
  return (
    <span className="vantios-step-off" aria-hidden="true">
      <X size={12} />
    </span>
  );
}

function StepsLive({ steps }: { steps: ToolStep[] }) {
  return (
    <ul className="vantios-steps" aria-label="Pasos">
      {steps.map((step) => (
        <li key={step.callId} className="vantios-step" data-status={step.status}>
          <span className="vantios-step-icon">
            <StepIcon status={step.status} />
          </span>
          <span className="vantios-step-label">{step.label}</span>
          {step.durationMs !== undefined ? (
            <span className="vantios-step-dur">{step.durationMs} ms</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The step's Spanish label as a name ("Revisando documentos de Arconte"), without the trailing ellipsis. */
function plainLabel(step: ToolStep): string {
  return step.label.replace(/(…|\.\.\.)\s*$/, '').trim() || step.tool;
}

function StepsSummary({ steps, showToolIds }: { steps: ToolStep[]; showToolIds: boolean }) {
  const total = steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
  const noun = steps.length === 1 ? 'herramienta' : 'herramientas';
  return (
    <details className="vantios-used">
      <summary>
        <span className="vantios-ok" aria-hidden="true">
          <Check size={10} strokeWidth={3} />
        </span>
        <span>
          Usó {steps.length} {noun} · {formatSeconds(total)}
        </span>
        <ChevronRight size={14} className="vantios-chev" aria-hidden="true" />
      </summary>
      <ul className="vantios-tl">
        {steps.map((step) => (
          <li key={step.callId}>
            <span className="vantios-meta">
              {step.durationMs !== undefined ? <span>{step.durationMs} ms</span> : null}
            </span>
            <span className="vantios-tool-name">{plainLabel(step)}</span>
            {showToolIds ? <code className="vantios-tool">{step.tool}</code> : null}
            {step.summary ? <span className="vantios-what">{step.summary}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Sources({ steps }: { steps: ToolStep[] }) {
  const sources = steps.filter((s) => s.status === 'ok' && s.tool.startsWith('kb.'));
  if (sources.length === 0) return null;
  return (
    <div className="vantios-srcs" aria-label="Fuentes">
      {sources.map((s) => (
        <span key={s.callId} className="vantios-src">
          <BookOpen size={12} aria-hidden="true" />
          {s.summary || s.label}
        </span>
      ))}
    </div>
  );
}

function ConfirmCard({
  confirm,
  username,
  onDecide,
}: {
  confirm: PendingConfirm;
  username: string;
  onDecide: (actionId: string, decision: 'confirm' | 'reject') => void;
}) {
  const { state } = confirm;
  return (
    <section className="vantios-confirm" aria-label="Confirmar acción">
      <header>
        <ShieldCheck size={14} aria-hidden="true" />
        Necesita tu confirmación
      </header>
      <div className="vantios-confirm-body">
        <h3>{confirm.title}</h3>
        {confirm.card ? (
          <ProposalCard
            card={confirm.card}
            linkLabel={
              confirm.tool === 'sellium.import' && state.kind === 'confirmed'
                ? 'Ver la carga y deshacerla'
                : undefined
            }
          />
        ) : (
          <p className="vantios-confirm-summary">{keepAmounts(confirm.summary)}</p>
        )}
        {state.kind === 'confirmed' ? (
          <p className="vantios-done vantios-done-y" role="status">
            <span className="vantios-ok" aria-hidden="true">
              <Check size={10} strokeWidth={3} />
            </span>
            Aprobado por {username} ·{' '}
            {new Date(state.at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
          </p>
        ) : state.kind === 'rejected' ? (
          <p className="vantios-done vantios-done-n" role="status">
            Cancelado. No se aprobó nada.
          </p>
        ) : state.kind === 'replaced' ? (
          <p className="vantios-done vantios-done-n" role="status">
            Reemplazada por la tarjeta corregida de más abajo.
          </p>
        ) : state.kind === 'gone' ? (
          <p className="vantios-deny" role="status">
            {state.message}
          </p>
        ) : (
          <>
            <p className="vantios-confirm-note">
              Se aprueba a tu nombre y queda en la auditoría. VantiOS no hace nada hasta que
              confirmes.
            </p>
            {state.kind === 'failed' ? (
              <p className="vantios-inline-error" role="alert">
                {state.message}
              </p>
            ) : null}
            <div className="vantios-confirm-row">
              <button
                type="button"
                className="vantios-btn"
                disabled={state.kind === 'working'}
                onClick={() => onDecide(confirm.actionId, 'reject')}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="vantios-btn vantios-btn-primary"
                disabled={state.kind === 'working'}
                aria-busy={state.kind === 'working'}
                onClick={() => onDecide(confirm.actionId, 'confirm')}
              >
                Aprobar
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Actions({
  content,
  feedback,
  onFeedback,
}: {
  content: string;
  feedback: ChatFeedback | null;
  /** Without it (the Setup playground, answers the server never stored) there are no thumbs. */
  onFeedback?: (next: ChatFeedback | null) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      className="vantios-acts"
      role="group"
      aria-label="Acciones sobre la respuesta"
      data-marked={feedback ? 'true' : undefined}
    >
      <button
        type="button"
        className="vantios-ib vantios-ib-sm"
        aria-label={copied ? 'Respuesta copiada' : 'Copiar respuesta'}
        onClick={() => {
          void navigator.clipboard?.writeText(content).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      {onFeedback ? <FeedbackControl value={feedback} onChange={onFeedback} /> : null}
    </div>
  );
}

export interface MessageRowProps {
  /** A replay outside the chat (Setup) shows the mark without movement. */
  staticMark?: boolean;
  message: ChatMessage;
  username: string;
  avatarUrl?: string;
  showSteps: boolean;
  /** Show each tool's internal id next to its name (admins in the Setup playground). */
  showToolIds?: boolean;
  onResume: (messageId: string) => void;
  onDecide: (messageId: string, actionId: string, decision: 'confirm' | 'reject') => void;
  /** Saves (or withdraws, with `null`) the person's 👍/👎 on this answer (S28). */
  onFeedback?: (messageId: string, next: ChatFeedback | null) => Promise<boolean>;
  savedReportKeys?: ReadonlySet<string>;
  savingReportId?: string | null;
  onSaveReport?: (messageId: string, report: VantiosVisualReportDto) => void;
  onExpandReport?: (messageId: string, report: VantiosVisualReportDto) => void;
}

/**
 * One message. Memoized on its props: while a run streams only the active message object is
 * replaced, so every other row keeps its DOM and never re-animates.
 */
export const MessageRow = memo(function MessageRow({
  message,
  username,
  avatarUrl,
  showSteps,
  showToolIds = false,
  onResume,
  onDecide,
  onFeedback,
  savedReportKeys,
  savingReportId,
  onSaveReport,
  onExpandReport,
  staticMark = false,
}: MessageRowProps) {
  if (message.role === 'user') {
    return (
      <div className="vantios-msg vantios-mu" data-testid="vantios-message-user">
        <div className="vantios-bub">
          {message.voiceSeconds ? (
            <span className="vantios-voicetag">
              <Mic size={12} aria-hidden="true" />
              Nota de voz · {formatClock(message.voiceSeconds)}
            </span>
          ) : null}
          {message.content}
          {message.attachments && message.attachments.length > 0 ? (
            <ul className="vantios-msgfiles" aria-label="Archivos adjuntos">
              {message.attachments.map((file) => (
                <li key={file.id}>
                  <Paperclip size={12} aria-hidden="true" />
                  <span className="vantios-file-name">{file.name}</span>
                  <span className="vantios-file-note">{formatSize(file.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Avatar data-testid="vantios-user-avatar" name={username} photoUrl={avatarUrl} size="sm" />
      </div>
    );
  }
  const { steps, streaming, error } = message;
  const liveSteps = streaming || steps.some((s) => s.status === 'running');
  return (
    <div
      className="vantios-msg vantios-ma"
      data-testid="vantios-message-assistant"
      aria-busy={streaming}
    >
      {staticMark ? <VantiosLogo size={26} /> : <VantiosMark size={26} />}
      <div className="vantios-body">
        {showSteps && steps.length > 0 ? (
          liveSteps ? <StepsLive steps={steps} /> : <StepsSummary steps={steps} showToolIds={showToolIds} />
        ) : null}
        {message.content ? (
          <div className="vantios-md" data-streaming={streaming ? 'true' : undefined}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeSanitize]}
              components={{ a: MarkdownLink }}
            >
              {message.content}
            </ReactMarkdown>
          </div>
        ) : streaming && steps.length === 0 ? (
          <span className="vantios-caret" aria-hidden="true" />
        ) : null}
        {message.stopped ? <p className="vantios-stopped">Respuesta detenida.</p> : null}
        {!streaming ? <Sources steps={steps} /> : null}
        {message.visualReports && message.visualReports.length > 0 && onSaveReport && onExpandReport
          ? message.visualReports.map((report) => {
              const key = reportSavedKey(report);
              return (
                <VisualReportCard
                  key={report.id}
                  report={report}
                  saved={savedReportKeys?.has(key) ?? false}
                  saving={savingReportId === report.id}
                  onSave={(r) => onSaveReport(message.id, r)}
                  onExpand={(r) => onExpandReport(message.id, r)}
                />
              );
            })
          : null}
        {message.confirm ? (
          <ConfirmCard
            confirm={message.confirm}
            username={username}
            onDecide={(actionId, decision) => onDecide(message.id, actionId, decision)}
          />
        ) : null}
        {error ? (
          <div className="vantios-err" role="alert">
            <span>{userMessage(error, 'El turno no se pudo completar.')}</span>
            {error.retryable ? (
              <button type="button" onClick={() => onResume(message.id)}>
                Retomar
              </button>
            ) : null}
          </div>
        ) : null}
        {!streaming && message.content ? (
          <Actions
            content={message.content}
            feedback={message.feedback ?? null}
            onFeedback={
              onFeedback && message.serverId ? (next) => onFeedback(message.id, next) : undefined
            }
          />
        ) : null}
      </div>
    </div>
  );
});
