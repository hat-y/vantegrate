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

export type LabView = 'probar' | 'instrucciones' | 'casos' | 'pruebas';

export const INSTRUCTIONS_HREF = `${tryHref(TRY_ARCONTE)}&vista=instrucciones`;
export const CASES_HREF = `${tryHref(TRY_ARCONTE)}&vista=casos`;
export const TESTS_HREF = `${tryHref(TRY_ARCONTE)}&vista=pruebas`;
export const testHref = (id: string) => `${TESTS_HREF}&prueba=${encodeURIComponent(id)}`;

/**
 * Which tab, version, case and test the page of the agent shows, from its address. Changed with the history API,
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
  const write = useCallback((query: Record<string, string | undefined>, replace: boolean) => {
    const next = new URLSearchParams({ agente: TRY_ARCONTE });
    for (const [name, value] of Object.entries(query)) if (value) next.set(name, value);
    const href = `${window.location.pathname}?${next.toString()}`;
    window.history[replace ? 'replaceState' : 'pushState'](null, '', href);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  const go = useCallback(
    (view: LabView, caso?: string, replace = false, prueba?: string, revisar?: string) =>
      write({ vista: view === 'probar' ? undefined : view, prueba, caso, revisar }, replace),
    [write],
  );
  const openVersion = useCallback(
    (version: string, replace = false) => write({ vista: 'instrucciones', version }, replace),
    [write],
  );
  const asked = params.get('vista');
  return {
    view: (asked === 'casos' || asked === 'pruebas' || asked === 'instrucciones' ? asked : 'probar') as LabView,
    /** An id, `nueva`, `hoy` (what is in force) or `originales`. */
    version: params.get('version'),
    openVersion,
    caso: params.get('caso'),
    prueba: params.get('prueba'),
    /** The case waiting for a person. */
    revisar: params.get('revisar'),
    go,
  };
}
