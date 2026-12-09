'use client';

/**
 * AI summary — lives in the "Resumen" tab of the details drawer (it used to be
 * a header button + modal). The operator triggers it; the plain-text result is
 * shown inline with a model/usage attribution line. Not persisted.
 *
 * Click → POST /api/chat/conversations/:id/summarize.
 */

import { Sparkles } from 'lucide-react';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { summarizeErrorMessage } from '@/custom/lib/chat/chatMessages';
import { useSummarizeMutation } from '@/custom/lib/chat/chatConsoleQueries';

function canGrant(permissions: ReadonlySet<string>, key: string): boolean {
  if (permissions.size === 0) return true;
  return permissions.has(key);
}

export interface SummarizeButtonProps {
  conversationId: string;
}

export default function SummarizeButton({ conversationId }: SummarizeButtonProps) {
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const summarize = useSummarizeMutation(conversationId);
  const result = summarize.data ?? null;
  const error = summarize.isError ? summarizeErrorMessage(summarize.error) : null;
  const pending = summarize.isPending;

  const canSummarize = canGrant(permissions, 'chat:read');
  if (!permsLoading && !canSummarize) return null;

  const disabled = pending || permsLoading;

  function trigger() {
    if (disabled) return;
    summarize.mutate();
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-text-main">Resumen del agente</h3>
      {result ? (
        <p
          data-testid="summary-body"
          className="whitespace-pre-line text-sm leading-5 text-text-main"
        >
          {result.summary}
        </p>
      ) : (
        <p className="text-xs text-text-muted">
          Generá un resumen con IA de los mensajes de la conversación. No se guarda.
        </p>
      )}
      <div>
        <button
          type="button"
          onClick={trigger}
          disabled={disabled}
          aria-disabled={disabled}
          className="inline-flex h-8 items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 text-xs font-semibold hover:bg-surface-alt disabled:cursor-wait disabled:opacity-70"
        >
          <Sparkles className="h-4 w-4" aria-hidden />
          {pending ? 'Resumiendo…' : result ? 'Volver a resumir' : 'Resumir con IA'}
        </button>
      </div>
      {error ? (
        <p className="text-xs text-status-danger" role="alert">
          {error}
        </p>
      ) : null}
      {result && (result.model || result.usage.promptTokens != null) ? (
        <p className="text-xs text-text-muted">
          {result.model ? <span className="font-mono">{result.model}</span> : null}
          {result.usage.promptTokens != null || result.usage.completionTokens != null
            ? ` · ${result.usage.promptTokens ?? '?'} in · ${result.usage.completionTokens ?? '?'} out`
            : null}
        </p>
      ) : null}
    </div>
  );
}
