import dynamic from 'next/dynamic';

const InboxPage = dynamic(() => import('@/core/modules/arconte/components/InboxPage'), {
  loading: () => (
    <p role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
      Cargando documentos…
    </p>
  ),
});

/** Registry entry of the Arconte "Mesa de entrada" tab (componentKey `ArconteInboxPage`). */
export default function ArconteInboxPage() {
  return <InboxPage />;
}
