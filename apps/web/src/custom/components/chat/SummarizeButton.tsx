'use client';

/**
 * AI summary button — operator-triggered summary of the conversation.
 *
 * Lives in the thread header (top-right, next to HitlControlButton).
 * Click → POST /api/chat/conversations/:id/summarize → opens
 * ConversationSummaryModal with the result.
 *
 * Refines the existing button vocabulary (HitlControlButton) so the two
 * read as a coherent pair: same height (h-9), same padding, same border
 * treatment, same loading/disabled states. Different copy and an
 * ✨ sparkles icon to mark the AI action.
 */

import { useRef, useState } from 'react';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import ConversationSummaryModal from './ConversationSummaryModal';

function canGrant(permissions: ReadonlySet<string>, key: string): boolean {
  if (permissions.size === 0) return true;
  return permissions.has(key);
}

export interface SummarizeButtonProps {
  conversationId: string;
}

interface SummaryResponse {
  summary: string;
  model: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null };
}

export default function SummarizeButton({ conversationId }: SummarizeButtonProps) {
  const { permissions, loading: permsLoading } = useEffectivePermissions();
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<SummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const canSummarize = canGrant(permissions, 'chat:read');
  if (!permsLoading && !canSummarize) return null;

  const disabled = pending || permsLoading;
  const title = pending
    ? 'Resumiendo…'
    : 'Generar un resumen con IA de esta conversación';

  async function trigger() {
    if (inFlightRef.current || disabled) return;
    inFlightRef.current = true;
    setPending(true);
    setError(null);

    try {
      const res = await fetch(`/api/chat/conversations/${conversationId}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        const msg =
          data.message ||
          (res.status === 502
            ? 'El servicio de IA no respondió. Reintentá en un momento.'
            : res.status === 503
              ? 'El servicio de resumen no está configurado. Avisale al administrador.'
              : `No se pudo generar el resumen (HTTP ${res.status}).`);
        setError(msg);
        return;
      }
      const body = (await res.json()) as unknown as SummaryResponse;
      setResult(body);
      setOpen(true);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? `Error de red: ${err.message}`
          : 'Error de red desconocido.',
      );
    } finally {
      setPending(false);
      inFlightRef.current = false;
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={trigger}
        disabled={disabled}
        title={title}
        aria-disabled={disabled}
        aria-label="Resumir con IA"
        className={`h-9 px-3 rounded-lg border text-xs font-semibold transition inline-flex items-center justify-center gap-1.5 ${
          pending
            ? 'bg-violet-50 border-violet-200 text-violet-700'
            : 'bg-surface border-border-subtle text-text-main hover:bg-surface-alt'
        } ${pending || permsLoading ? 'opacity-70 cursor-wait' : ''}`}
      >
        {pending ? (
          <>
            <svg
              className="w-3.5 h-3.5 animate-spin"
              fill="none"
              viewBox="0 0 24 24"
              aria-hidden
            >
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
              />
            </svg>
            <span>Resumiendo…</span>
          </>
        ) : (
          <>
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.6}
              aria-hidden
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0 1.423 1.423Z"
              />
            </svg>
            <span>Resumir</span>
          </>
        )}
      </button>
      {error ? (
        <p className="text-[10px] text-red-600 max-w-[14rem] text-right" role="alert">
          {error}
        </p>
      ) : null}
      {open && result ? (
        <ConversationSummaryModal
          conversationId={conversationId}
          result={result}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
