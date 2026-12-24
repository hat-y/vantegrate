'use client';

/**
 * What a record page remembers in its address: the tab and each list as the person left them.
 * In the address and not in storage, so «Atrás» finds it, a link opens clean and two browser tabs
 * never mix. It is written without navigating: nothing is loaded again.
 */

import { useCallback, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

const search = () => new URLSearchParams(window.location.search);

function read(prefix: string): string {
  const found = new URLSearchParams();
  for (const [name, value] of search()) {
    if (name.startsWith(prefix)) found.append(name.slice(prefix.length), value);
  }
  return found.toString();
}

/** Replaces every member under `prefix`. */
function write(prefix: string, members: URLSearchParams): void {
  const next = search();
  for (const name of [...next.keys()]) {
    if (name.startsWith(prefix)) next.delete(name);
  }
  for (const [name, value] of members) next.append(prefix + name, value);
  const query = next.toString();
  const href = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
  // No state of its own: the router keeps the one it has and learns the new address.
  window.history.replaceState(null, '', href);
  listeners.forEach((listener) => listener());
}

/**
 * The members under `prefix`, as a query string without it, and how to replace them. The server
 * renders none: the page as it starts.
 */
export function usePageState(prefix: string): [string, (members: URLSearchParams) => void] {
  const stored = useSyncExternalStore(
    subscribe,
    () => read(prefix),
    () => '',
  );
  const replace = useCallback((members: URLSearchParams) => write(prefix, members), [prefix]);
  return [stored, replace];
}
