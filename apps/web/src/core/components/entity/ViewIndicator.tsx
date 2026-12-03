'use client';

// ---------------------------------------------------------------------------
// ViewIndicator.tsx — small badge that reflects the auto-save state of the
// user's saved view (PR3b WU-7).
//
// Renders:
//   • status='idle'   → nothing (the toolbar stays quiet on idle).
//   • status='saving' → "Guardando…" with a pulse dot.
//   • status='saved'  → "Guardado" with a check mark, for 2s.
//   • status='error'  → "Error al guardar" with a Reintentar button.
//   • banner='forbidden' → sticky inline banner (REQ-FE-VIEW-005).
//
// REQ-FE-VIEW-004 (text reflects status).
// REQ-FE-VIEW-005 (banner + retry on 403).
// REQ-GEN-009: no per-object text.
// ---------------------------------------------------------------------------

import React from 'react';
import { Check, Loader2, AlertTriangle } from 'lucide-react';
import type { ViewSaveStatus, ViewBanner } from '@/custom/types/viewPreferences';

export interface ViewIndicatorProps {
  status: ViewSaveStatus;
  banner?: ViewBanner | null;
  onRetry?: () => void;
  /** Locale of the messages. Defaults to 'es'. */
  locale?: 'es' | 'en';
}

const MESSAGES_ES = {
  saving: 'Guardando…',
  saved: 'Guardado',
  error: 'Error al guardar',
  retry: 'Reintentar',
  forbidden:
    'Tu vista guardada pertenece a otra cuenta. Vuelve a guardar para reclamar la vista.',
};

const MESSAGES_EN = {
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Failed to save',
  retry: 'Retry',
  forbidden:
    'Your saved view belongs to another account. Save again to claim the view.',
};

export default function ViewIndicator({
  status,
  banner,
  onRetry,
  locale = 'es',
}: ViewIndicatorProps): React.ReactElement | null {
  const messages = locale === 'en' ? MESSAGES_EN : MESSAGES_ES;

  // Banner takes precedence over the inline badge when present.
  if (banner === 'forbidden') {
    return (
      <div
        data-testid="view-indicator-banner"
        role="status"
        className="flex items-center gap-2 rounded-md border border-status-warning/30 bg-status-warning-soft px-3 py-2 text-sm text-status-warning"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="flex-1">{messages.forbidden}</span>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            data-testid="view-indicator-retry"
            className="text-xs font-semibold uppercase tracking-wide underline-offset-2 hover:underline"
          >
            {messages.retry}
          </button>
        ) : null}
      </div>
    );
  }

  if (status === 'idle') return null;

  if (status === 'saving') {
    return (
      <span
        data-testid="view-indicator"
        data-status="saving"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted"
      >
        <Loader2
          className="h-3.5 w-3.5 animate-spin"
          aria-hidden="true"
        />
        <span>{messages.saving}</span>
      </span>
    );
  }

  if (status === 'saved') {
    return (
      <span
        data-testid="view-indicator"
        data-status="saved"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-status-success"
      >
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{messages.saved}</span>
      </span>
    );
  }

  // status === 'error'
  return (
    <span
      data-testid="view-indicator"
      data-status="error"
      className="inline-flex items-center gap-1.5 text-xs font-medium text-status-danger"
    >
      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{messages.error}</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          data-testid="view-indicator-retry"
          className="ml-1 underline-offset-2 hover:underline"
        >
          {messages.retry}
        </button>
      ) : null}
    </span>
  );
}
