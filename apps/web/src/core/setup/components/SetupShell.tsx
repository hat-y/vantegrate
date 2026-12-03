'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SetupSection } from '../types';
import { matchSetupQuickFind } from '../quickFind';
import { SetupSidebar } from './SetupSidebar';
import { SetupSearchInput } from './SetupSearchInput';
import { SetupQuickFindProvider } from './SetupQuickFindContext';

export interface SetupShellProps {
  sections: SetupSection[];
  children: React.ReactNode;
}

/**
 * Persistent Setup chrome: Búsqueda rápida (workspace filter) + tree.
 * Find state is shared with SetupHome via context so the right pane
 * filters in sync with the rail.
 */
export function SetupShell({ sections, children }: SetupShellProps) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim();
  const searchActive = normalizedQuery !== '';

  const match = useMemo(
    () => matchSetupQuickFind(sections, normalizedQuery),
    [sections, normalizedQuery],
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
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      ) {
        return;
      }
      event.preventDefault();
      document.getElementById('setup-quick-find')?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openFirstHit = (): void => {
    const hit = match.hits[0];
    if (!hit) return;
    router.push(hit.href);
  };

  const quickFindValue = useMemo(
    () => ({ query, setQuery, searchActive, match }),
    [query, searchActive, match],
  );

  return (
    <SetupQuickFindProvider value={quickFindValue}>
      <div className="grid grid-cols-1 lg:grid-cols-[248px_minmax(0,1fr)] lg:min-h-[calc(100vh-7.5rem)]">
        <aside className="border-b border-border-subtle bg-surface lg:sticky lg:top-[7.5rem] lg:max-h-[calc(100vh-7.5rem)] lg:self-start lg:overflow-y-auto lg:border-b-0 lg:border-r lg:border-border-subtle">
          <div className="px-3 pb-5 pt-4">
            <SetupSearchInput
              value={query}
              onChange={setQuery}
              onSubmitSearch={openFirstHit}
              resultStatus={statusText}
              className="mb-3"
            />
            {searchActive && resultCount === 0 ? (
              <p
                className="rounded-sm border border-dashed border-border-subtle bg-background px-2.5 py-3 text-[12px] leading-snug text-text-muted"
                role="status"
              >
                No hay elementos que coincidan con «{normalizedQuery}». Probá
                otro término o{' '}
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  limpiá la búsqueda
                </button>
                .
              </p>
            ) : (
              <SetupSidebar
                sections={sections}
                matchedSectionIds={match.matchedSectionIds}
                matchedGroupKeys={match.matchedGroupKeys}
                matchedItemKeys={match.matchedItemKeys}
                searchActive={searchActive}
              />
            )}
          </div>
        </aside>

        <div className="min-w-0 bg-background px-4 py-5 sm:px-6 lg:px-8 lg:py-6">
          {children}
        </div>
      </div>
    </SetupQuickFindProvider>
  );
}
