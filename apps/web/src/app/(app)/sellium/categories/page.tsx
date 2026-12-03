import EntityScreen from '@/core/components/entity/EntityScreen';

interface RouteProps {
  searchParams?: Promise<{ mode?: string; page?: string }>;
}

export default async function SelliumCategoriesRoute({ searchParams }: RouteProps) {
  return (
    <div className="space-y-6">
      <EntityScreen objectKey="Category" slug="categories" searchParams={searchParams} />
    </div>
  );
}
