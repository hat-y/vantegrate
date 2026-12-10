import Link from 'next/link';

export function SinAplicaciones({ canManageSetup }: { canManageSetup: boolean }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-border-subtle bg-surface px-8 py-12 text-center shadow-sm">
      <h1 className="font-display text-2xl font-bold text-text-main">
        Tu empresa todavía no tiene aplicaciones habilitadas
      </h1>
      <p className="mt-2 text-sm text-text-muted">
        Pedile al administrador que habilite una aplicación.
      </p>
      {canManageSetup ? (
        <Link
          href="/setup"
          className="mt-6 inline-flex rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
        >
          Ir a Configuración
        </Link>
      ) : null}
    </div>
  );
}
