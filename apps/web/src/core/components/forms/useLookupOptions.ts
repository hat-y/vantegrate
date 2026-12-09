'use client';

import { useQuery } from '@tanstack/react-query';
import {
  fetchLookupOptions,
  type LookupOption,
} from './lookupOptions';

const EMPTY: ReadonlyArray<LookupOption> = [];

/**
 * Prefer server-hydrated options. When the parent modal did not pass any
 * (related-list create, order line editor), load the target object's records.
 */
export function useLookupOptions(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): ReadonlyArray<LookupOption> {
  const seededReady = Boolean(seeded && seeded.length > 0);
  const { data } = useQuery({
    queryKey: ['lookup-options', targetApiName],
    queryFn: () => fetchLookupOptions(targetApiName as string).catch(() => [] as LookupOption[]),
    enabled: !seededReady && Boolean(targetApiName),
  });

  if (seededReady && seeded) return seeded;
  return data ?? EMPTY;
}
