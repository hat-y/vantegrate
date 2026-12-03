'use client';

type RunState = 'idle' | 'submitting' | 'error-initializing' | 'error-other';

interface RunButtonProps {
  onClick: () => void;
  disabled?: boolean;
  state?: RunState;
}

/**
 * Stateless button. The graceful "Backend initializing" UX lives in the
 * parent page (ArconteProcessPage) via `<BackendInitializingNotice />`,
 * which renders the inline copy from
 * `src/custom/components/arconte/BackendInitializingNotice.tsx`. The
 * `error-initializing` state here only disables the button so the user
 * can't re-submit while the backend is unreachable.
 */
export function RunButton({ onClick, disabled = false, state = 'idle' }: RunButtonProps) {
  const isSubmitting = state === 'submitting';

  return (
    <div>
      <button
        data-testid="arconte-run-button"
        onClick={onClick}
        disabled={disabled || isSubmitting || state === 'error-initializing'}
        className="rounded-lg bg-primary px-6 py-2.5 font-semibold text-white transition hover:bg-primary-strong disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isSubmitting ? 'Procesando…' : 'Procesar'}
      </button>
      {state === 'error-other' && (
        <p className="mt-2 text-sm text-status-danger">Ocurrió un error. Reintentá.</p>
      )}
    </div>
  );
}
