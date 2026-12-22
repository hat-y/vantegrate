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
 * `failed` tells a catalogue that could not be read from an empty one.
 */
export function useLookupOptionsQuery(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): { options: ReadonlyArray<LookupOption>; failed: boolean; retry: () => void } {
  // Unresolved references alone are not a catalogue: the target is still loaded.
  const seededReady = Boolean(seeded?.some((o) => !o.unresolved));
  const { data, isError, refetch } = useQuery({
    queryKey: ['lookup-options', targetApiName],
    queryFn: () => fetchLookupOptions(targetApiName as string),
    enabled: !seededReady && Boolean(targetApiName),
    retry: false,
  });

  return {
    options: seededReady && seeded ? seeded : seeded?.length ? [...seeded, ...(data ?? EMPTY)] : (data ?? EMPTY),
    failed: !seededReady && isError && !data,
    retry: () => void refetch(),
  };
}

export function useLookupOptions(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): ReadonlyArray<LookupOption> {
  return useLookupOptionsQuery(targetApiName, seeded).options;
}
