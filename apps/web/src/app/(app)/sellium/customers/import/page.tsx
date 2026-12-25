import { Suspense } from 'react';
import ImportPage from '@/core/modules/sellium/excel/ImportPage';

export default function ImportCustomersRoute() {
  return (
    <Suspense fallback={null}>
      <ImportPage object="Customer" />
    </Suspense>
  );
}
