'use client';

import { useToast } from '@/core/components/ui/Toast';
import { copyText } from '@/core/setup/components/emailMailboxes/shared';

export function useCopy() {
  const { toast } = useToast();
  return async (value: string, done: string) => {
    const ok = await copyText(value);
    toast(
      ok
        ? { title: done, type: 'success' }
        : { title: 'No se pudo copiar. Seleccioná el texto y copialo a mano.', type: 'error' },
    );
    return ok;
  };
}
