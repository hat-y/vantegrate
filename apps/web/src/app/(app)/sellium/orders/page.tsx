import EntityScreen from '@/core/components/entity/EntityScreen';

interface RouteProps {
  searchParams?: Promise<{
    mode?: string;
    page?: string;
    selected?: string;
  }>;
}

export default async function SelliumOrdersRoute({ searchParams }: RouteProps) {
  return (
    <div className="space-y-6">
      <EntityScreen objectKey="Order" slug="orders" searchParams={searchParams} />
    </div>
  );
}
