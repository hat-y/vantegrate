'use client';

import { useQuery } from '@tanstack/react-query';
import { MODELS_KEY, models } from './api';

/** The name of a model, or its id when the catalogue does not have it. */
export function useModelName() {
  const catalogue = useQuery({ queryKey: MODELS_KEY, queryFn: models, retry: false });
  return (id: string) => catalogue.data?.models.find((m) => m.id === id)?.name ?? id;
}
