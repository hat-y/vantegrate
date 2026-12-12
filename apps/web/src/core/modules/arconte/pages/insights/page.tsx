import dynamic from 'next/dynamic';

const InsightsPage = dynamic(() => import('@/core/modules/arconte/components/InsightsPage'), {
  loading: () => (
    <p role="status" className="min-h-64 px-4 py-16 text-center text-sm text-text-muted">
      Cargando estadísticas…
    </p>
  ),
});

/** Registry entry of the Arconte "Estadísticas" tab (componentKey `ArconteStatsPage`). */
export default function ArconteStatsPage() {
  return <InsightsPage />;
}
