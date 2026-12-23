'use client';

import { useCallback } from 'react';
import { useToast } from '@/core/components/ui/Toast';
import { customerTwinsAction } from '@/core/modules/customers/actions';
import { sharedWith } from '@/core/modules/customers/twinCopy';
import { CUSTOMER_KEY } from './entityExtensionKeys';

/**
 * What a person is told after saving a record from a form: a customer that looks repeated, with
 * the way to the other one. The save has already happened.
 */
export function useSavedNotice(objectKey: string): (recordId: string) => void {
  const { toast } = useToast();
  return useCallback(
    (recordId: string) => {
      if (objectKey !== CUSTOMER_KEY) return;
      // Without an answer there is no notice here; the record page asks again and says so.
      void customerTwinsAction(recordId).then(
        (result) => {
          if (result.kind !== 'ok' || result.items.length === 0) return;
          const [twin] = result.items;
          toast({
            title: 'Posible duplicado',
            description: `Se parece a ${twin.name ?? 'otro cliente'}: ${sharedWith(twin.matches, twin.values)}.`,
            type: 'info',
            link: { label: `Abrir ${twin.name ?? 'cliente'}`, href: `/sellium/customers/${twin.id}` },
          });
        },
        () => undefined,
      );
    },
    [objectKey, toast],
  );
}
