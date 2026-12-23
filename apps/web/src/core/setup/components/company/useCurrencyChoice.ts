'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import {
  CURRENCY_QUERY_KEY,
  CurrencyApiError,
  fetchDefaultCurrency,
  updateDefaultCurrency,
  type TenantCurrency,
} from '../../currency/client';

/** The default currency and the choice not saved yet. `forbidden`: this person does not see it. */
export function useCurrencyChoice() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [picked, setPicked] = useState<TenantCurrency | null>(null);
  const query = useQuery({ queryKey: CURRENCY_QUERY_KEY, queryFn: fetchDefaultCurrency, retry: false });
  const save = useMutation({
    mutationFn: updateDefaultCurrency,
    onSuccess: (saved) => {
      queryClient.setQueryData(CURRENCY_QUERY_KEY, saved);
      setPicked(null);
      toast({ title: 'Moneda por defecto actualizada.', type: 'success' });
    },
    onError: (err: unknown, currency) => {
      toast({
        title: userMessage(err, 'No se pudo guardar la moneda. Intentá de nuevo.'),
        type: 'error',
        action: { label: 'Reintentar', onClick: () => save.mutate(currency) },
      });
    },
  });
  const stored = query.data?.currency ?? null;
  const dirty = picked !== null && picked !== stored;
  return {
    query,
    forbidden: query.error instanceof CurrencyApiError && query.error.status === 403,
    selected: picked ?? stored,
    dirty,
    saving: save.isPending,
    pick: setPicked,
    discard: () => setPicked(null),
    save: () => {
      if (picked && dirty) save.mutate(picked);
    },
  };
}
