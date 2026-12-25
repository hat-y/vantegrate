'use client';

import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  fetchLookupOptions,
  searchLookupOptions,
  LOOKUP_SEARCH_MAX,
  type LookupOption,
} from './lookupOptions';
import { BackendError } from '@/core/lib/errors/userError';

const EMPTY: ReadonlyArray<LookupOption> = [];

/**
 * Prefer server-hydrated options. When the parent modal did not pass any
 * (related-list create, order line editor), load the target object's records.
 * `failed` tells a catalogue that could not be read from an empty one.
 */
export function useLookupOptionsQuery(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): { options: ReadonlyArray<LookupOption>; failed: boolean; denied: boolean; retry: () => void } {
  // Unresolved references alone are not a catalogue: the target is still loaded.
  const seededReady = Boolean(seeded?.some((o) => !o.unresolved));
  const { data, error, isError, refetch } = useQuery({
    queryKey: ['lookup-options', targetApiName],
    queryFn: () => fetchLookupOptions(targetApiName as string),
    enabled: !seededReady && Boolean(targetApiName),
    retry: false,
  });

  return {
    options: seededReady && seeded ? seeded : seeded?.length ? [...seeded, ...(data ?? EMPTY)] : (data ?? EMPTY),
    failed: !seededReady && isError && !data,
    // Not a failure to try again: this person may not read the object.
    denied: !seededReady && !data && error instanceof BackendError && (error.status === 403 || error.status === 404),
    retry: () => void refetch(),
  };
}

export function useLookupOptions(
  targetApiName: string | null,
  seeded: ReadonlyArray<LookupOption> | undefined,
): ReadonlyArray<LookupOption> {
  return useLookupOptionsQuery(targetApiName, seeded).options;
}

const SEARCH_DEBOUNCE_MS = 250;

/**
 * Server search of a capped catalogue. The answer is keyed by the text, so an old one is never
 * shown for a newer text and its request is aborted; the previous answer stays while the next loads.
 */
export function useLookupSearch(targetApiName: string | null, enabled: boolean) {
  const [typed, setTyped] = useState('');
  const [term, setTerm] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  /** What the person typed; `null` or blank ends the search. */
  const onType = (text: string | null) => {
    const next = (text ?? '').trim().slice(0, LOOKUP_SEARCH_MAX);
    if (timer.current) clearTimeout(timer.current);
    setTyped(next);
    if (!next) setTerm('');
    else timer.current = setTimeout(() => setTerm(next), SEARCH_DEBOUNCE_MS);
  };

  const query = useQuery({
    queryKey: ['lookup-search', targetApiName, term],
    queryFn: ({ signal }) => searchLookupOptions(targetApiName as string, term, signal),
    enabled: enabled && Boolean(targetApiName) && term !== '',
    placeholderData: keepPreviousData,
    retry: false,
  });

  const active = enabled && typed !== '';
  const pending = active && (typed !== term || query.isFetching);
  const failed = active && !pending && query.isError;
  return { onType, pending, failed, result: active && !failed ? query.data : undefined };
}
