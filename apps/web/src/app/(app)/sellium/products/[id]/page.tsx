import EntityScreen from '@/core/components/entity/EntityScreen';

interface RouteProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{
    mode?: string;
    page?: string;
    selected?: string;
  }>;
}

export default async function SelliumProductDetailRoute({
  params,
  searchParams,
}: RouteProps) {
  const { id } = await params;
  return (
    <div className="space-y-6">
      <EntityScreen
        objectKey="Product"
        slug="products"
        recordId={id}
        searchParams={searchParams}
      />
    </div>
  );
}
