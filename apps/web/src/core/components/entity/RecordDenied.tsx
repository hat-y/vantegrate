import EmptyState from '@/core/components/ui/EmptyState';

/** A screen or record the person may not see. Says nothing about whether the record exists. */
export default function RecordDenied() {
  return (
    <div role="alert" data-testid="record-denied">
      <EmptyState
        title="No tenés permiso para ver esto"
        description="Si lo necesitás, pedile acceso a un administrador."
        action={
          // A full load: the person may have no screen of this app to go back to.
          // eslint-disable-next-line @next/next/no-html-link-for-pages
          <a
            href="/inicio"
            className="inline-flex min-h-11 items-center rounded-lg border border-border-subtle bg-surface px-5 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-10"
          >
            Ir al inicio
          </a>
        }
      />
    </div>
  );
}
