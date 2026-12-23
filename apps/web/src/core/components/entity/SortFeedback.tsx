'use client';

// ---------------------------------------------------------------------------
// SortFeedback.tsx — client component for a sort the server refused (the list
// is a server component and cannot call hooks): it says so once and takes the
// order out of the URL, so no header claims an order that was not applied.
// ---------------------------------------------------------------------------

import { useEffect } from 'react';
import { useToast } from '@/core/components/ui/Toast';
import { useListViewState } from '@/core/lib/registry/useListViewState';

export default function SortFeedback({ objectApiName }: { objectApiName: string }) {
  const { toast } = useToast();
  const [, { setSort }] = useListViewState(objectApiName);

  useEffect(() => {
    toast({
      type: 'info',
      title: 'No se pudo ordenar por esta columna',
      description: 'Se muestra el orden de siempre.',
    });
    setSort([]);
    // Once on mount, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
