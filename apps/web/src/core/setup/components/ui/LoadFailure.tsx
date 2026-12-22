import React from 'react';
import { setupBtn } from './controls';

/** A list or panel that could not be loaded: what failed and «Reintentar». */
export function LoadFailure({
  message,
  onRetry,
  busy = false,
}: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
}) {
  return (
    <div
      className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger"
    >
      <p role="alert">{message}</p>
      <button type="button" className={`${setupBtn} mt-3`} disabled={busy} onClick={onRetry}>
        Reintentar
      </button>
    </div>
  );
}
