'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import type { SetupItem, SetupSection } from '../types';
import { setupNavFor } from '../nav';
import { useSetupQuickFind } from './SetupQuickFindContext';
import { SetupPageHeader } from './ui/SetupPageHeader';

export interface SetupHomeProps {
  /** Registry sections the caller may see (`setupSectionsFor`); the home regroups them by task. */
  sections: SetupSection[];
}

/** Frequent tasks; each one shows only when its page is visible to the caller. */
const SHORTCUTS: { title: string; description: string; href: string }[] = [
  {
    title: 'Invitar a una persona',
    description: 'Mandale un correo con el acceso y elegí qué conjuntos recibe.',
    href: '/setup/administracion/users',
  },
  {
    title: 'Cambiar qué puede hacer un rol',
    description: 'Ajustá los permisos de un conjunto, por ejemplo el Agente de ventas.',
    href: '/setup/administracion/permission-sets',
  },
  {
    title: 'Armar un equipo con varios conjuntos',
    description: 'Agrupá conjuntos y sumalos a las personas de una vez.',
    href: '/setup/administracion/permission-set-groups',
  },
  {
    title: 'Mostrar u ocultar una pestaña',
    description: 'El menú de cada app.',
    href: '/setup/administracion/navegacion',
  },
  {
    title: 'Ordenar las carpetas del chat',
    description: 'Las conversaciones nuevas se acomodan solas según tus reglas.',
    href: '/setup/administracion/carpetas',
  },
  {
    title: 'Cambiar la moneda',
    description: 'Pesos (ARS) o dólares (USD) para los productos nuevos.',
    href: '/setup/administracion/moneda',
  },
];

const CARD =
  'block rounded-xl border border-border-subtle bg-surface p-4 transition-colors hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary';

function ItemLink({ item }: { item: SetupItem }) {
  return (
    <Link href={item.HREF ?? '/setup'} className={CARD}>
      <span className="block text-sm font-semibold text-text-main">{item.LABEL}</span>
      <span className="mt-1 block text-sm text-text-muted">{item.DESCRIPTION}</span>
    </Link>
  );
}

function ItemsGrid({ items }: { items: readonly SetupItem[] }) {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {items.map((item) =>
        item.COMING_SOON ? (
          <div
            key={item.ID}
            aria-disabled="true"
            className="rounded-xl border border-dashed border-border-subtle p-4 text-text-muted"
          >
            <span className="flex items-center justify-between gap-2 text-sm font-semibold">
              {item.LABEL}
              <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs">
                Próximamente
              </span>
            </span>
            <span className="mt-1 block text-sm">{item.DESCRIPTION}</span>
          </div>
        ) : (
          <ItemLink key={item.ID} item={item} />
        ),
      )}
    </div>
  );
}

/**
 * Setup home (task first): frequent tasks and every visible item grouped by area, with product apps
 * organized under Aplicaciones. Search state comes from SetupQuickFindContext.
 */
export function SetupHome({ sections }: SetupHomeProps) {
  const nav = useMemo(() => setupNavFor(sections), [sections]);
  const { query, setQuery, searchActive, match } = useSetupQuickFind();

  const available = useMemo(
    () =>
      new Set(
        nav
          .flatMap((s) => [
            ...s.items.map((i) => i.HREF),
            ...(s.groups ?? []).flatMap((g) => g.items.map((i) => i.HREF)),
          ])
          .filter(Boolean),
      ),
    [nav],
  );
  const shortcuts = SHORTCUTS.filter((s) => available.has(s.href));

  const results = useMemo(
    () =>
      nav.flatMap((section) => [
        ...section.items
          .filter(
            (item) => match.matchedItemKeys.has(`${section.ID}/${item.ID}`) && !item.COMING_SOON,
          )
          .map((item) => ({ key: `${section.ID}/${item.ID}`, label: section.LABEL, item })),
        ...(section.groups ?? []).flatMap((group) =>
          group.items
            .filter(
              (item) =>
                match.matchedItemKeys.has(`${section.ID}/${group.ID}/${item.ID}`) &&
                !item.COMING_SOON,
            )
            .map((item) => ({
              key: `${section.ID}/${group.ID}/${item.ID}`,
              label: `${section.LABEL} · ${group.LABEL}`,
              item,
            })),
        ),
      ]),
    [nav, match.matchedItemKeys],
  );

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración' }]}
        title="Configuración"
        description="Elegí qué querés ajustar, o buscalo en el menú lateral (atajo «/»)."
      />

      {searchActive ? (
        results.length === 0 ? (
          <div
            role="status"
            className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-10 text-center"
          >
            <p className="text-sm font-semibold text-text-main">No encontramos «{query.trim()}»</p>
            <p className="mt-1 text-sm text-text-muted">
              Probá con otra palabra, o elegí un área del menú.
            </p>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="mt-3 text-sm font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            >
              Limpiar búsqueda
            </button>
          </div>
        ) : (
          <section aria-label="Resultados" className="grid gap-3 md:grid-cols-2">
            {results.map(({ key, label, item }) => (
              <div key={key}>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {label}
                </p>
                <ItemLink item={item} />
              </div>
            ))}
          </section>
        )
      ) : (
        <>
          {shortcuts.length > 0 ? (
            <section aria-labelledby="setup-home-frequent" className="space-y-3">
              <h2 id="setup-home-frequent" className="font-display text-base font-semibold text-primary">
                Lo más frecuente
              </h2>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {shortcuts.map((s) => (
                  <Link key={s.href} href={s.href} className={CARD}>
                    <span className="block text-sm font-semibold text-text-main">{s.title}</span>
                    <span className="mt-1 block text-sm text-text-muted">{s.description}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}

          {nav.map((section) => (
            <section
              key={section.ID}
              aria-labelledby={`setup-home-${section.ID}`}
              className="space-y-4"
            >
              <h2
                id={`setup-home-${section.ID}`}
                className="scroll-mt-20 font-display text-base font-semibold text-primary"
              >
                {section.LABEL}
              </h2>
              {section.groups && section.groups.length > 0 ? (
                <div className="space-y-5">
                  {section.groups.map((group) => (
                    <div key={group.ID} className="space-y-3">
                      <h3
                        id={`setup-home-${group.ID}`}
                        className="scroll-mt-20 text-sm font-semibold uppercase tracking-wide text-text-muted"
                      >
                        {group.LABEL}
                      </h3>
                      <ItemsGrid items={group.items} />
                    </div>
                  ))}
                </div>
              ) : (
                <ItemsGrid items={section.items} />
              )}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
