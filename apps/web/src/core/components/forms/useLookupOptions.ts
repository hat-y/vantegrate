'use client';

import { useEffect, useState } from 'react';
import {
  fetchLookupOptions,
  type LookupOption,
} from './lookupOptions';

/**
 * Prefer server-hydrated options. When the parent modal did not pass any
 * (related-list create, order line editor), load the target object's records.
 */
export function useLookupOptions(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): ReadonlyArray<LookupOption> {
  const seededReady = Boolean(seeded && seeded.length > 0);
  const [fetched, setFetched] = useState<LookupOption[]>([]);

  useEffect(() => {
    if (seededReady || !targetApiName) {
      setFetched([]);
      return;
    }
    let cancelled = false;
    void fetchLookupOptions(targetApiName)
      .then((options) => {
        if (!cancelled) setFetched(options);
      })
      .catch(() => {
        if (!cancelled) setFetched([]);
      });
    return () => {
      cancelled = true;
    };
  }, [targetApiName, seededReady]);

  return seededReady && seeded ? seeded : fetched;
}
