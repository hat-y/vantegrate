import { Suspense } from 'react';
import ImportPage from '@/core/modules/sellium/excel/ImportPage';

export default function ImportCategoriesRoute() {
  return (
    <Suspense fallback={null}>
      <ImportPage object="Category" />
    </Suspense>
  );
}
