'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { SetupSection } from '../types';
import { setupNavFor } from '../nav';
import { matchSetupQuickFind } from '../quickFind';
import { SetupSidebar } from './SetupSidebar';
import { SetupSearchInput } from './SetupSearchInput';
import { SetupQuickFindProvider } from './SetupQuickFindContext';

export interface SetupShellProps {
  /** Registry sections the caller may see (`setupSectionsFor`); the shell regroups them by task. */
  sections: SetupSection[];
  children: React.ReactNode;
}

/**
 * Persistent Setup chrome on every /setup page: Búsqueda rápida on top of the sidebar, the grouped
 * navigation under it, the page on the right. The search state is shared with the home through
 * context so both use the same matching (`quickFind.ts`).
 */
export function SetupShell({ sections, children }: SetupShellProps) {
  const router = useRouter();
  const nav = useMemo(() => setupNavFor(sections), [sections]);
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim();
  const searchActive = normalizedQuery !== '';

  const match = useMemo(
    () => matchSetupQuickFind(nav, normalizedQuery),
    [nav, normalizedQuery],
  );

  const resultCount = match.hits.length;
  const statusText = !searchActive
    ? ''
    : resultCount === 0
      ? 'Sin resultados'
      : resultCount === 1
        ? '1 resultado · Enter abre el primero'
        : `${resultCount} resultados · Enter abre el primero`;

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== '/' || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const target = ev.target;
      if (!(target instanceof HTMLElement)) return;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      ) {
        return;
      }
      ev.preventDefault();
      document.getElementById('setup-quick-find')?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openFirstHit = useCallback((): void => {
    const hit = match.hits[0];
    if (!hit) return;
    router.push(hit.href);
  }, [match.hits, router]);

  const quickFindValue = useMemo(
    () => ({ query, setQuery, searchActive, match, openFirstHit }),
    [query, searchActive, match, openFirstHit],
  );

  return (
    <SetupQuickFindProvider value={quickFindValue}>
      <div className="grid grid-cols-1 lg:min-h-[calc(100vh-7.5rem)] lg:grid-cols-[248px_minmax(0,1fr)]">
        <aside className="border-b border-border-subtle bg-surface lg:sticky lg:top-[7.5rem] lg:max-h-[calc(100vh-7.5rem)] lg:self-start lg:overflow-y-auto lg:border-b-0 lg:border-r">
          <div className="px-3 pb-5 pt-4">
            <Link
              href="/setup"
              className="mb-3 block rounded-lg px-3 py-2 text-sm font-semibold text-text-main hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              Configuración
            </Link>
            <SetupSearchInput
              value={query}
              onChange={setQuery}
              onSubmitSearch={openFirstHit}
              resultStatus={statusText}
              placeholder="Buscar en Configuración…"
              className="mb-4"
            />
            {searchActive && resultCount === 0 ? (
              <p
                className="rounded-lg border border-dashed border-border-subtle bg-background px-3 py-3 text-sm text-text-muted"
                role="status"
              >
                No hay elementos que coincidan con «{normalizedQuery}». Probá otro término o{' '}
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  limpiá la búsqueda
                </button>
                .
              </p>
            ) : (
              <SetupSidebar
                sections={nav}
                matchedItemKeys={match.matchedItemKeys}
                searchActive={searchActive}
              />
            )}
          </div>
        </aside>

        <div className="min-w-0 bg-background px-4 py-5 sm:px-6 lg:px-8 lg:py-6">{children}</div>
      </div>
    </SetupQuickFindProvider>
  );
}
