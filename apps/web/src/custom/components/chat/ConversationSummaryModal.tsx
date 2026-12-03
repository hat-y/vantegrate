'use client';

/**
 * Modal that displays an AI-generated conversation summary.
 *
 * Triggered by SummarizeButton. The body is plain-text from OpenRouter;
 * we render it with preserved newlines (whitespace-pre-line) so the
 * summary stays readable.
 *
 * Modal is dismissable with the X button, the backdrop click, or
 * the Escape key. A small footer shows the model + token usage as
 * an attribution line.
 */

import { useEffect, useRef } from 'react';

export interface ConversationSummaryModalResult {
  summary: string;
  model: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null };
}

export interface ConversationSummaryModalProps {
  conversationId: string;
  result: ConversationSummaryModalResult;
  onClose: () => void;
}

export default function ConversationSummaryModal({
  conversationId,
  result,
  onClose,
}: ConversationSummaryModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      dialogRef.current?.focus();
    }, 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Resumen de la conversación"
        tabIndex={-1}
        data-testid="summary-modal"
        className="w-full max-w-xl rounded-2xl bg-surface shadow-2xl border border-border-subtle flex flex-col overflow-hidden max-h-[80vh]"
      >
        <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-border-subtle">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-100 text-violet-700"
            >
              <svg
                className="w-3.5 h-3.5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1.6}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423Z"
                />
              </svg>
            </span>
            <h2 className="text-base font-bold text-text-main">
              Resumen de la conversación
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar resumen"
            className="h-8 w-8 rounded-full flex items-center justify-center text-text-muted hover:bg-surface-alt hover:text-text-main transition"
          >
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          <p
            data-testid="summary-body"
            className="text-sm leading-relaxed text-text-main whitespace-pre-line"
          >
            {result.summary}
          </p>
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-2.5 border-t border-border-subtle bg-surface-alt/40 text-[11px] text-text-muted">
          <span>
            Conversación <code className="font-mono">#{conversationId}</code>
          </span>
          <span className="flex items-center gap-3">
            {result.model ? (
              <span className="font-mono">{result.model}</span>
            ) : null}
            {result.usage.promptTokens !== null || result.usage.completionTokens !== null ? (
              <span>
                {result.usage.promptTokens ?? '?'} in · {result.usage.completionTokens ?? '?'} out
              </span>
            ) : null}
          </span>
        </footer>
      </div>
    </div>
  );
}
