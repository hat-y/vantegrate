'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import type { SetupSection } from '../types';
import { setupNavFor } from '../nav';
import { matchSetupQuickFind, type SetupQuickFindMatch } from '../quickFind';
import { SetupSidebar } from './SetupSidebar';
import { SetupSearchInput } from './SetupSearchInput';
import { SetupQuickFindProvider } from './SetupQuickFindContext';

export interface SetupShellProps {
  /** Registry sections the caller may see (`setupSectionsFor`); the shell regroups them by task. */
  sections: SetupSection[];
  children: React.ReactNode;
}

function activeLabelOf(nav: readonly SetupSection[], pathname: string): string {
  const isMatch = (href?: string): boolean =>
    !!href && (pathname === href || pathname.startsWith(`${href}/`));
  for (const section of nav) {
    const flatHit = section.items.find((item) => isMatch(item.HREF));
    if (flatHit) return flatHit.LABEL;
    for (const group of section.groups ?? []) {
      const groupedHit = group.items.find((item) => isMatch(item.HREF));
      if (groupedHit) return `${group.LABEL} · ${groupedHit.LABEL}`;
    }
  }
  return 'Configuración';
}

function SetupNavPanel({
  nav,
  query,
  normalizedQuery,
  searchActive,
  statusText,
  match,
  onQueryChange,
  onSubmitSearch,
  onNavigate,
}: {
  nav: SetupSection[];
  query: string;
  normalizedQuery: string;
  searchActive: boolean;
  statusText: string;
  match: SetupQuickFindMatch;
  onQueryChange: (value: string) => void;
  onSubmitSearch: () => void;
  onNavigate?: () => void;
}) {
  return (
    <>
      <SetupSearchInput
        label="Buscar en Configuración"
        hideLabel
        value={query}
        onChange={onQueryChange}
        onSubmitSearch={onSubmitSearch}
        resultStatus={statusText}
        placeholder="Buscar…"
        className="mb-4"
      />
      {searchActive && match.hits.length === 0 ? (
        <p
          className="rounded-lg border border-dashed border-border-subtle bg-background px-3 py-3 text-sm text-text-muted"
          role="status"
        >
          No hay elementos que coincidan con «{normalizedQuery}». Probá otro término o{' '}
          <button
            type="button"
            onClick={() => onQueryChange('')}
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
          onNavigate={onNavigate}
        />
      )}
    </>
  );
}

/**
 * Persistent container-aware Setup chrome on every /setup page. When `<main>` is >= 920px wide,
 * renders a sticky left sidebar below the 56px top bar; below 920px (mobile, tablet, and laptop
 * with VantiOS docked side-by-side) it collapses cleanly into a compact sticky sub-bar + slide-over
 * Drawer so forms and tables never get crushed.
 */
export function SetupShell({ sections, children }: SetupShellProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const nav = useMemo(() => setupNavFor(sections), [sections]);
  const [query, setQuery] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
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

  const activeLabel = useMemo(() => activeLabelOf(nav, pathname), [nav, pathname]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && drawerOpen) {
        setDrawerOpen(false);
        return;
      }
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
  }, [drawerOpen]);

  const openFirstHit = useCallback((): void => {
    const hit = match.hits[0];
    if (!hit) return;
    setDrawerOpen(false);
    router.push(hit.href);
  }, [match.hits, router]);

  const quickFindValue = useMemo(
    () => ({ query, setQuery, searchActive, match, openFirstHit }),
    [query, searchActive, match, openFirstHit],
  );

  return (
    <SetupQuickFindProvider value={quickFindValue}>
      <div data-tone="neutral" className="grid grid-cols-1 @[920px]/workspace:min-h-[calc(100vh-3.5rem)] @[920px]/workspace:grid-cols-[256px_minmax(0,1fr)]">
        {/* Compact sticky sub-bar below 920px container width (mobile, tablet, laptop + VantiOS). */}
        <div className="sticky top-14 z-30 flex min-h-12 items-center justify-between gap-3 border-b border-border-subtle bg-surface px-4 py-1.5 @[920px]/workspace:hidden">
          <button
            type="button"
            aria-expanded={drawerOpen}
            aria-controls="setup-mobile-drawer"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text-main transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <Menu className="size-4 shrink-0" aria-hidden="true" />
            <span>Configuración</span>
          </button>
          <span className="min-w-0 truncate text-xs font-semibold text-text-muted">
            {activeLabel}
          </span>
        </div>

        <aside className="hidden border-r border-border-subtle bg-surface @[920px]/workspace:sticky @[920px]/workspace:top-14 @[920px]/workspace:block @[920px]/workspace:h-[calc(100dvh-3.5rem)] @[920px]/workspace:self-start @[920px]/workspace:overflow-y-auto">
          <div className="px-3 pb-5 pt-4">
            <SetupNavPanel
              nav={nav}
              query={query}
              normalizedQuery={normalizedQuery}
              searchActive={searchActive}
              statusText={statusText}
              match={match}
              onQueryChange={setQuery}
              onSubmitSearch={openFirstHit}
            />
          </div>
        </aside>

        {drawerOpen ? (
          <div className="fixed inset-x-0 top-14 bottom-0 z-50 flex @[920px]/workspace:hidden">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Cerrar menú de Configuración"
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-x-0 top-14 bottom-0 bg-text-main/35"
            />
            <div
              id="setup-mobile-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Navegación de Configuración"
              className="relative z-10 flex h-full w-[min(304px,86vw)] flex-col border-r border-border-subtle bg-surface shadow-xl"
            >
              <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
                <span className="text-sm font-semibold text-text-main">Configuración</span>
                <button
                  type="button"
                  aria-label="Cerrar menú"
                  onClick={() => setDrawerOpen(false)}
                  className="grid size-9 place-items-center rounded-lg border border-border-subtle bg-surface text-text-main transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-3 pt-3 pb-24 sm:pb-6">
                <SetupNavPanel
                  nav={nav}
                  query={query}
                  normalizedQuery={normalizedQuery}
                  searchActive={searchActive}
                  statusText={statusText}
                  match={match}
                  onQueryChange={setQuery}
                  onSubmitSearch={openFirstHit}
                  onNavigate={() => setDrawerOpen(false)}
                />
              </div>
            </div>
          </div>
        ) : null}

        <div className="min-w-0 bg-background px-4 py-5 pb-24 sm:px-6 @[920px]/workspace:px-8 @[920px]/workspace:py-6 @[920px]/workspace:pb-24">
          {children}
        </div>
      </div>
    </SetupQuickFindProvider>
  );
}
