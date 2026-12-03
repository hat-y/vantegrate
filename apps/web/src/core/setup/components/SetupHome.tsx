'use client';

import React, { useMemo } from 'react';
import { usePathname } from 'next/navigation';
import type { SetupSection } from '../types';
import { sectionLeafItems } from '../types';
import { SetupItemRow } from './SetupItemRow';
import { useSetupQuickFind } from './SetupQuickFindContext';

export interface SetupHomeProps {
  /**
   * Sections passed in from the server route. Kept as a prop instead
   * of imported directly so tests can substitute a fixture, and so
   * the server route remains the gate for auth and profile filtering.
   */
  sections: SetupSection[];
}

/**
 * Setup section landing (right panel). Shares Quick Find with the shell
 * so the workspace filter reshapes this list in sync with the rail.
 */
export function SetupHome({ sections }: SetupHomeProps) {
  const pathname = usePathname() ?? '';
  const { query, setQuery, searchActive, match } = useSetupQuickFind();

  const sectionMatch = pathname.match(/^\/setup\/([^/]+)/);
  const urlSectionId = sectionMatch?.[1] ?? null;
  const isRootSetup = pathname === '/setup' || pathname === '/setup/';
  const activeSectionId = urlSectionId ?? sections[0]?.ID ?? null;

  const activeSection = useMemo<SetupSection | null>(() => {
    if (!activeSectionId) return null;
    return sections.find((s) => s.ID === activeSectionId) ?? null;
  }, [sections, activeSectionId]);

  const allLeaves = useMemo(() => {
    if (!activeSection) return [];
    return sectionLeafItems(activeSection);
  }, [activeSection]);

  const visibleItems = useMemo(() => {
    if (!searchActive) return allLeaves;
    if (!activeSection) return [];
    return allLeaves.filter((item) =>
      match.matchedItemKeys.has(`${activeSection.ID}/${item.ID}`),
    );
  }, [activeSection, allLeaves, searchActive, match.matchedItemKeys]);

  const title = isRootSetup
    ? 'Configuración'
    : (activeSection?.LABEL ?? 'Configuración');
  const subtitle = isRootSetup
    ? 'Administrá tu organización, agentes y preferencias.'
    : searchActive
      ? visibleItems.length === 0
        ? `Ningún resultado para «${query}» en esta sección.`
        : `${visibleItems.length} de ${allLeaves.length} elementos coinciden.`
      : `${allLeaves.length} ${
          allLeaves.length === 1 ? 'elemento' : 'elementos'
        } en esta sección.`;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="font-display text-2xl font-bold text-text-main">
          {title}
        </h1>
        <p className="mt-1 text-sm text-text-muted">{subtitle}</p>
      </header>

      <section
        aria-label="Detalle de la sección"
        className="min-h-[24rem] rounded-xl border border-border-subtle bg-surface px-2 py-2 sm:px-3 sm:py-3"
      >
        {activeSection ? (
          visibleItems.length === 0 ? (
            <div className="px-3 py-10 text-center">
              <p className="text-sm text-text-muted">
                {searchActive
                  ? `No hay coincidencias para «${query}» aquí.`
                  : 'No hay elementos en esta sección.'}
              </p>
              {searchActive ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="mt-3 text-sm font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  Limpiar búsqueda
                </button>
              ) : null}
            </div>
          ) : (
            <ul className="divide-y divide-border-subtle">
              {visibleItems.map((item) => (
                <li key={item.ID}>
                  <SetupItemRow section={activeSection} item={item} />
                </li>
              ))}
            </ul>
          )
        ) : (
          <p className="py-8 text-center text-sm text-text-muted">
            Seleccioná una sección para ver sus elementos.
          </p>
        )}
      </section>
    </div>
  );
}
