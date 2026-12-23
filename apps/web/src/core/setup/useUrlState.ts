'use client';

/**
 * The URL as the state of the Setup lists (search, filters, sort, page). Writes replace the history
 * entry, with the History API that the Next router follows, so typing asks the server for nothing.
 */

import { useCallback, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import type { DataTableSort } from '@/core/components/ui/DataTable';

const EVENT = 'setup:url';

function subscribe(notify: () => void): () => void {
  window.addEventListener('popstate', notify);
  window.addEventListener(EVENT, notify);
  return () => {
    window.removeEventListener('popstate', notify);
    window.removeEventListener(EVENT, notify);
  };
}

/** Sets the given parameters and leaves every other one; `''` or `null` takes one out. */
export function writeUrl(patch: Record<string, string | null>, mode: 'replace' | 'push' = 'replace'): void {
  const params = new URLSearchParams(window.location.search);
  for (const [name, value] of Object.entries(patch)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const query = params.toString();
  const href = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
  window.history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', href);
  window.dispatchEvent(new Event(EVENT));
}

export function useUrlParams(): URLSearchParams {
  // Only to be painted again when the router moves; the address bar is what is read.
  useSearchParams();
  const search = useSyncExternalStore(subscribe, () => window.location.search, () => '');
  return new URLSearchParams(search);
}

/** `value` when it is one of `allowed`, else `fallback`. */
export function oneOf<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * The sort of a table in `?orden=&dir=`. `columns` maps the word in the URL to the column.
 * Ascending is the default and is not written.
 */
export function useUrlSort(
  columns: Readonly<Record<string, string>>,
  names: { order: string; dir: string } = { order: 'orden', dir: 'dir' },
): [DataTableSort | null, (next: DataTableSort | null) => void] {
  const params = useUrlParams();
  const { order, dir } = names;
  const word = params.get(order) ?? '';
  const sort: DataTableSort | null = Object.hasOwn(columns, word)
    ? { key: columns[word]!, direction: params.get(dir) === 'desc' ? 'desc' : 'asc' }
    : null;
  const setSort = useCallback(
    (next: DataTableSort | null) => {
      const nextWord = next ? Object.keys(columns).find((w) => columns[w] === next.key) : undefined;
      writeUrl({ [order]: nextWord ?? null, [dir]: nextWord && next?.direction === 'desc' ? 'desc' : null });
    },
    [columns, order, dir],
  );
  return [sort, setSort];
}
