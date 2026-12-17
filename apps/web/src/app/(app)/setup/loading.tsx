export default function SetupLoading() {
  return (
    <div
      role="status"
      aria-label="Cargando configuración"
      className="space-y-6"
    >
      <span className="sr-only">Cargando configuración…</span>
      <div className="space-y-2">
        <div className="h-3.5 w-44 animate-pulse rounded bg-surface-alt" />
        <div className="h-8 w-64 animate-pulse rounded bg-surface-alt" />
        <div className="h-4 w-96 max-w-full animate-pulse rounded bg-surface-alt" />
      </div>
      <div className="min-h-48 animate-pulse rounded-xl border border-border-subtle bg-surface shadow-card" />
      <div className="min-h-40 animate-pulse rounded-xl border border-border-subtle bg-surface shadow-card" />
    </div>
  );
}
