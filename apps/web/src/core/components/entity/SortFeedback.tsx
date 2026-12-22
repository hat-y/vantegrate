'use client';

// ---------------------------------------------------------------------------
// SortFeedback.tsx — client component that surfaces a non-modal toast when
// the server-side sort request was rejected by the backend.
//
// Why a client wrapper: EntityList is a server component that cannot call
// hooks itself. When the listing fetch surfaces a `sortRejection`, we pass
// the offending key into this client child and let React effect fire the
// toast once on mount. Render stays deterministic and the toast only fires
// for actual rejection events the user can act on.
// ---------------------------------------------------------------------------

import { useEffect } from 'react';
import { useToast } from '@/core/components/ui/Toast';

export interface SortFeedbackProps {
  /** The sort keys the user requested (raw URL form, e.g. `['-createdAt']`). */
  requestedSort: string[];
  /** The backend's error message, if any. */
  errorMessage?: string | null;
}

/**
 * Fire-and-forget toast on mount when a sort rejection happened. Safe to
 * leave in the tree when there is no rejection — `requestedSort` is empty
 * or `errorMessage` is null and the effect short-circuits.
 */
export default function SortFeedback({
  requestedSort,
  errorMessage,
}: SortFeedbackProps) {
  const { toast } = useToast();

  useEffect(() => {
    if (requestedSort.length === 0) return;
    const friendlyKey = requestedSort
      .map((k) => (k.startsWith('-') ? `${k.slice(1)} (desc)` : `${k} (asc)`))
      .join(', ');
    toast({
      type: 'info',
      title: 'No se puede ordenar por esta columna',
      description: errorMessage
        ? `El backend rechazó el orden por «${friendlyKey}»: ${errorMessage.replace(/\.$/, '')}. Se mostraron los registros con el orden por defecto.`
        : `El backend rechazó el orden por «${friendlyKey}». Se mostraron los registros con el orden por defecto.`,
    });
    // We deliberately toast only once on mount, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
