'use client';

import { useQuery } from '@tanstack/react-query';

/** One figure source of a summary. `denied` also covers what the caller does not even ask for. */
export interface Source<T> {
  state: 'loading' | 'denied' | 'failed' | 'ok';
  data?: T;
  busy: boolean;
  retry: () => void;
}

export function useSource<T>(key: readonly unknown[], load: () => Promise<T>, enabled = true): Source<T> {
  const query = useQuery({ queryKey: key, queryFn: load, enabled, retry: false });
  const refused = (query.error as { status?: number } | null)?.status === 403;
  const state =
    !enabled || refused ? 'denied' : query.data !== undefined ? 'ok' : query.isError ? 'failed' : 'loading';
  return {
    state,
    data: state === 'ok' ? query.data : undefined,
    busy: query.isFetching,
    retry: () => void query.refetch(),
  };
}

/** A read of the BFF for the routes that have no client of their own; rejects with the status. */
export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw Object.assign(new Error(`GET ${url}`), { status: res.status });
  return (await res.json()) as T;
}
