'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { TRY_ARCONTE, tryHref } from './section';

const CHANGED = 'lab:url';

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(CHANGED, listener);
  };
}

export const CASES_HREF = `${tryHref(TRY_ARCONTE)}&vista=casos`;

/**
 * Which tab and case the page of the agent shows, from its address. Changed with the history API,
 * which the router of Next follows: the page is not loaded again and «Atrás» works.
 */
export function useLabUrl() {
  // Read on every render: a navigation of the router changes the address without telling anyone.
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => '',
  );
  const params = new URLSearchParams(search);
  const go = useCallback((view: 'probar' | 'casos', caso?: string, replace = false) => {
    const next = new URLSearchParams({ agente: TRY_ARCONTE });
    if (view === 'casos') next.set('vista', view);
    if (caso) next.set('caso', caso);
    const href = `${window.location.pathname}?${next.toString()}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  return {
    view: params.get('vista') === 'casos' ? ('casos' as const) : ('probar' as const),
    caso: params.get('caso'),
    go,
  };
}
