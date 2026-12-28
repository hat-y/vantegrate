'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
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
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => '',
  );
  // A link of the router renders first and writes the address afterwards: read it again then.
  const routed = useSearchParams()?.toString();
  useEffect(() => {
    window.dispatchEvent(new Event(CHANGED));
  }, [routed]);
  const params = new URLSearchParams(search);
  const go = useCallback((view: LabView, caso?: string, replace = false, prueba?: string, revisar?: string) => {
    const next = new URLSearchParams({ agente: TRY_ARCONTE });
    if (view !== 'probar') next.set('vista', view);
    if (prueba) next.set('prueba', prueba);
    if (caso) next.set('caso', caso);
    if (revisar) next.set('revisar', revisar);
    const href = `${window.location.pathname}?${next.toString()}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  const asked = params.get('vista');
  return {
    view: (asked === 'casos' || asked === 'pruebas' ? asked : 'probar') as LabView,
    caso: params.get('caso'),
    prueba: params.get('prueba'),
    /** The case waiting for a person. */
    revisar: params.get('revisar'),
    go,
  };
}
