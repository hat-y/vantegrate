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
      const envelope = (err ?? {}) as { code?: string; message?: string };
      const message =
        envelope.message && envelope.message.trim()
          ? envelope.message
          : 'No se pudo guardar el registro';
      toast({
        type: 'error',
        title: 'No se pudo guardar',
        description: message,
      });
      // Preserve the code on the envelope for callers that introspect.
      void envelope.code;
    },
    [toast],
  );

  return { onSuccess, onError };
}