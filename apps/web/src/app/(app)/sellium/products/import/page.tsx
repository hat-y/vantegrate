import { Suspense } from 'react';
import ImportPage from '@/core/modules/sellium/excel/ImportPage';

export default function ImportProductsRoute() {
  return (
    <Suspense fallback={null}>
      <ImportPage object="Product" />
    </Suspense>
  );
}
