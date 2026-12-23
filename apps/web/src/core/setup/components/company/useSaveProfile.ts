'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { announceShellStale } from '../../shellRefresh';
import type { CompanyProfileDto } from '@vantegrate/api-types';
import { invalidateClientBrandCache } from '@/core/auth/clientBrand';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { COMPANY_PROFILE_QUERY_KEY, CompanyApiError } from '../../company/client';

/** One write of the company profile or its logo, from the window that holds it. */
export function useSaveProfile(onSaved: () => void) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const mutation = useMutation({
    mutationFn: (write: () => Promise<CompanyProfileDto>) => write(),
    onSuccess: (saved) => {
      queryClient.setQueryData(COMPANY_PROFILE_QUERY_KEY, saved);
      // The name and the logo are also in the server frame.
      announceShellStale();
      invalidateClientBrandCache();
      toast({ title: 'Datos de la empresa actualizados.', type: 'success' });
      onSaved();
    },
    onError: (err: unknown) => {
      if (err instanceof CompanyApiError) setFieldErrors(err.fieldErrors);
      toast({ title: userMessage(err, 'No se pudieron guardar los cambios. Intentá de nuevo.'), type: 'error' });
    },
  });
  return {
    pending: mutation.isPending,
    fieldErrors,
    setFieldErrors,
    save: (write: () => Promise<CompanyProfileDto>) => {
      setFieldErrors({});
      mutation.mutate(write);
    },
  };
}
