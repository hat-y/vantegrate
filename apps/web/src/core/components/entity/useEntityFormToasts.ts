'use client';

// ---------------------------------------------------------------------------
// useEntityFormToasts.ts — returns toast handlers bound to an objectKey.
// Helper for EntityForm + EntityFormModal (FE-003 / FE-004).
//
// onSuccess is intentionally a no-op: CreateEntityButton owns the success
// copy ("<Singular> creado") so the user only sees ONE toast on creation.
// The handler stays on the return value for backwards-compatible callers
// (EntityForm still invokes it from its success useEffect).
// ---------------------------------------------------------------------------

import { useCallback } from 'react';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';

export interface EntityFormToastHandlers {
  onSuccess: () => void;
  onError: (err: unknown) => void;
}

export function useEntityFormToasts(objectKey: string): EntityFormToastHandlers {
  const { toast } = useToast();
  // objectKey is retained in the signature for symmetry with the error path
  // and so future helpers (e.g. an "onSaved" copy that re-introduces
  // success copy) can reach for the singular label without re-plumbing.
  void objectKey;

  const onSuccess = useCallback(() => {
    // No-op: see file header. CreateEntityButton handles the success toast.
  }, []);

  const onError = useCallback(
    (err: unknown) => {
      toast({
        type: 'error',
        title: 'No se pudo guardar',
        description: userMessage(err, 'No se pudo guardar el registro'),
      });
    },
    [toast],
  );

  return { onSuccess, onError };
}