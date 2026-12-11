import { useSyncExternalStore } from 'react';

/**
 * next/navigation stand-in for the console tests. `replace` updates the search
 * the inbox reads, and notifies subscribers so a view click re-renders.
 */

let search = '';
const listeners = new Set<() => void>();

export function setConsoleSearch(next: string) {
  const value = next.replace(/^\?/, '');
  if (value === search) return;
  search = value;
  listeners.forEach((listener) => listener());
}

export function resetConsoleSearch() {
  search = '';
  listeners.forEach((listener) => listener());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export const consoleNavigation = {
  usePathname: () => '/sellium/chat-console',
  useSearchParams: () =>
    new URLSearchParams(useSyncExternalStore(subscribe, () => search, () => '')),
  useRouter: () => ({
    refresh: () => undefined,
    push: () => undefined,
    replace: (href: string) => {
      const q = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
      setConsoleSearch(q);
      window.history.replaceState(null, '', href);
    },
  }),
};
