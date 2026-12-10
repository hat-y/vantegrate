/** Estadísticas (T10): the screen arrives with its own task; until then the tab explains it. */
export function ArconteStatsPage() {
  return <ComingSoon title="Estadísticas" />;
}

/** Consola de Arconte (T11): the screen arrives with its own task. */
export function ArconteConsolePage() {
  return <ComingSoon title="Consola" />;
}

function ComingSoon({ title }: { title: string }) {
  return (
    <section className="rounded-xl border border-border-subtle bg-surface p-10 text-center shadow-card">
      <h1 className="font-display text-2xl font-bold tracking-tight text-text-main">{title}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-text-muted">
        Esta pantalla de Arconte todavía no está disponible. Mientras tanto podés trabajar desde la Mesa de entrada.
      </p>
    </section>
  );
}
