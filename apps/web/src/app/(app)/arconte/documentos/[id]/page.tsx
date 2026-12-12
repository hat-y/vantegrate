import dynamic from 'next/dynamic';

const ReviewPage = dynamic(() => import('@/core/modules/arconte/components/ReviewPage'), {
  loading: () => (
    <p role="status" className="min-h-64 py-16 text-center text-sm text-text-muted">
      Cargando documento…
    </p>
  ),
});

interface RouteProps {
  params: Promise<{ id: string }>;
}

/** Record page of an Arconte document (`/arconte/documentos/{id}`); the layout gates the app. */
export default async function ArconteDocumentRoute({ params }: RouteProps) {
  const { id } = await params;
  return <ReviewPage id={id} />;
}
