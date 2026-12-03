import EntityScreen from '@/core/components/entity/EntityScreen';

interface RouteProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{
    mode?: string;
    page?: string;
    selected?: string;
  }>;
}

export default async function SelliumCategoryDetailRoute({
  params,
  searchParams,
}: RouteProps) {
  const { id } = await params;
  return (
    <div className="space-y-6">
      <EntityScreen
        objectKey="Category"
        slug="categories"
        recordId={id}
        searchParams={searchParams}
      />
    </div>
  );
}
