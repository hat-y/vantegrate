import ReviewPage from '@/core/modules/arconte/components/ReviewPage';

interface RouteProps {
  params: Promise<{ id: string }>;
}

/** Record page of an Arconte document (`/arconte/documentos/{id}`); the layout gates the app. */
export default async function ArconteDocumentRoute({ params }: RouteProps) {
  const { id } = await params;
  return <ReviewPage id={id} />;
}
