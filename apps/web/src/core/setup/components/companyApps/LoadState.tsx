import React from 'react';
import { userMessage } from '@/core/lib/errors/userError';
import { LoadFailure } from '../ui/LoadFailure';

/** What an apps page shows until it has its data. */
export function AppsLoadState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error) {
    return <LoadFailure message={userMessage(error, 'No se pudieron cargar las apps.')} onRetry={onRetry} />;
  }
  return (
    <div
      aria-busy="true"
      data-setup-box=""
      className="min-h-72 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
    >
      <p className="text-sm text-text-muted">Cargando apps…</p>
    </div>
  );
}
