'use client';

/** The grants could not be read: the screen stays closed, but it is not a refusal. */
export default function PermissionsUnavailable() {
  return (
    <div
      role="alert"
      className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-4 text-sm text-status-danger"
    >
      <p>No se pudieron cargar tus permisos. Intentá de nuevo.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-2 inline-flex min-h-9 items-center rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        Reintentar
      </button>
    </div>
  );
}
