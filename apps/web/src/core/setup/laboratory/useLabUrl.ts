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

export type LabView = 'probar' | 'casos' | 'pruebas';

export const CASES_HREF = `${tryHref(TRY_ARCONTE)}&vista=casos`;
export const TESTS_HREF = `${tryHref(TRY_ARCONTE)}&vista=pruebas`;
export const testHref = (id: string) => `${TESTS_HREF}&prueba=${encodeURIComponent(id)}`;

/**
 * Which tab, case and test the page of the agent shows, from its address. Changed with the history API,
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
  const go = useCallback((view: LabView, caso?: string, replace = false, prueba?: string) => {
    const next = new URLSearchParams({ agente: TRY_ARCONTE });
    if (view !== 'probar') next.set('vista', view);
    if (prueba) next.set('prueba', prueba);
    if (caso) next.set('caso', caso);
    const href = `${window.location.pathname}?${next.toString()}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  const asked = params.get('vista');
  return {
    view: (asked === 'casos' || asked === 'pruebas' ? asked : 'probar') as LabView,
    caso: params.get('caso'),
    prueba: params.get('prueba'),
    go,
  };
}
