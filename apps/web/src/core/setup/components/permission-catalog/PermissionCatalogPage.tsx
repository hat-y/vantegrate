'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useVantiosActions } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  fetchObjectCatalog,
  fetchTabCatalog,
  getMutingSet,
  listPermissionSetGroups,
  listPermissionSets,
} from '../../permissions/client';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../../permissions/objectCatalog';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { SensiblePill } from '../permission-set-detail/ActionSwitchRow';
import { plural } from '../permission-sets/permissionSetMeta';
import { usePermissionSetUsage } from '../permission-sets/usePermissionSetUsage';
import { SetupPageHeader, setupBtn, setupInput } from '../ui';
import { buildCatalogGroups, differs, lowerFirst, type CatalogRow } from './catalogRows';

const EMPTY_TABS: TabCatalogEntry[] = [];

/**
 * «Catálogo de permisos»: every permission as a phrase, by app and object, with a column per set.
 * Read-only: permissions are edited inside each set. Touching a row answers «¿Quién puede…?» from
 * what is already loaded (sets, groups and their exceptions) plus the direct people per set.
 */
export function PermissionCatalogPage() {
  const setsQuery = useQuery({ queryKey: ['setup', 'permission-sets'], queryFn: listPermissionSets, retry: false });
  const groupsQuery = useQuery({
    queryKey: ['setup', 'permission-set-groups'],
    queryFn: listPermissionSetGroups,
    retry: false,
  });
  const objectCatalogQuery = useQuery({ queryKey: ['setup', 'object-catalog'], queryFn: fetchObjectCatalog, retry: false });
  const tabCatalogQuery = useQuery({ queryKey: ['setup', 'tab-catalog'], queryFn: fetchTabCatalog, retry: false });
  const vantios = useVantiosActions();

  const sets = useMemo(() => setsQuery.data ?? [], [setsQuery.data]);
  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const mutingQueries = useQueries({
    queries: groups
      .filter((item) => item.mutingSetKey)
      .map((item) => ({
        queryKey: ['setup', 'muting-set', item.mutingSetKey as string],
        queryFn: () => getMutingSet(item.mutingSetKey as string),
        retry: false,
      })),
  });
  const mutingOf = useMemo(() => {
    const map = new Map<string, { label: string; mutes: string[] }>();
    for (const q of mutingQueries) if (q.data) map.set(q.data.key, { label: q.data.label, mutes: q.data.mutes });
    return map;
  }, [mutingQueries]);
  const mutingPending = mutingQueries.some((q) => q.isPending);
  const mutingFailed = mutingQueries.some((q) => q.isError);

  const usage = usePermissionSetUsage(useMemo(() => sets.map((item) => item.key), [sets]));

  const catalog = useMemo<SetupObjectCatalog>(
    () => objectCatalogQuery.data ?? { objects: [...FALLBACK_OBJECT_CATALOG], fields: [] },
    [objectCatalogQuery.data],
  );
  const tabs = tabCatalogQuery.data?.tabs ?? EMPTY_TABS;
  const actions = vantios.isSuccess ? vantios.data : undefined;
  const allGroups = useMemo(
    () => buildCatalogGroups({ catalog, tabs, actions: actions ?? [] }),
    [catalog, tabs, actions],
  );
  const setGrants = useMemo(() => sets.map((item) => new Set(item.grants)), [sets]);

  const [query, setQuery] = useState('');
  const [app, setApp] = useState('');
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [selected, setSelected] = useState<CatalogRow | null>(null);

  const apps = useMemo(() => [...new Set(allGroups.map((item) => item.app))], [allGroups]);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      allGroups
        .filter((item) => !app || item.app === app)
        .map((item) => ({
          ...item,
          rows: item.rows.filter(
            (r) =>
              (!q || `${r.phrase} ${item.object} ${item.app}`.toLowerCase().includes(q)) &&
              (!onlyDiff || differs(r, setGrants)),
          ),
        }))
        .filter((item) => item.rows.length > 0),
    [allGroups, app, q, onlyDiff, setGrants],
  );
  const count = visible.reduce((n, item) => n + item.rows.length, 0);
  const loading = setsQuery.isPending;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Catálogo de permisos' },
        ]}
        title="Catálogo de permisos"
        description="Todo lo que se puede otorgar, por app y objeto, y qué conjuntos lo dan. Solo lectura: se edita dentro de cada conjunto."
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1 sm:max-w-sm">
          <label htmlFor="pc-find" className="mb-1 block text-sm font-semibold text-text-main">
            Buscar un permiso
          </label>
          <input
            id="pc-find"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Por ejemplo «eliminar»"
            autoComplete="off"
            className={setupInput}
          />
        </div>
        <div>
          <label htmlFor="pc-app" className="mb-1 block text-sm font-semibold text-text-main">
            Filtrar por app
          </label>
          <select
            id="pc-app"
            value={app}
            onChange={(e) => setApp(e.target.value)}
            className="min-h-11 rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary sm:min-h-9"
          >
            <option value="">Todas las apps</option>
            {apps.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-text-main sm:min-h-9">
          <input
            type="checkbox"
            checked={onlyDiff}
            onChange={(e) => setOnlyDiff(e.target.checked)}
            className="size-4 accent-primary"
          />
          Mostrar solo diferencias
        </label>
        <p className="ml-auto text-sm text-text-muted" role="status">
          {count} {count === 1 ? 'permiso' : 'permisos'}
        </p>
      </div>
      <p className="-mt-3 text-sm text-text-muted">
        Los permisos por campo se ven dentro de cada conjunto, en «Datos».
      </p>

      {setsQuery.isError ? (
        <div role="alert" className="space-y-3 rounded-xl border border-status-danger/40 bg-status-danger/10 p-4 text-sm text-status-danger">
          <p>No se pudieron cargar los conjuntos de permisos.</p>
          <button type="button" className={setupBtn} onClick={() => void setsQuery.refetch()}>
            Reintentar
          </button>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-label="Permisos por conjunto" className="overflow-x-auto rounded-xl border border-border-subtle bg-surface">
          {loading ? (
            <p className="px-4 py-8 text-center text-sm text-text-muted">Cargando permisos…</p>
          ) : count === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-text-muted">
              <p className="font-semibold text-text-main">No hay permisos con ese filtro</p>
              <p>Probá con otra palabra o desactivá «Mostrar solo diferencias».</p>
            </div>
          ) : (
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border-subtle text-xs font-medium text-text-muted">
                  <th scope="col" className="px-4 py-3">
                    Permiso
                  </th>
                  {sets.map((item) => (
                    <th key={item.key} scope="col" className="px-3 py-3 text-center">
                      {item.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((group) => (
                  <React.Fragment key={`${group.app}|${group.object}`}>
                    <tr className="bg-surface-alt">
                      <th scope="row" colSpan={sets.length + 1} className="px-4 py-2 text-xs font-semibold text-text-main">
                        {group.app} · {group.object}
                      </th>
                    </tr>
                    {group.rows.map((r) => (
                      <tr
                        key={r.key}
                        className={`border-b border-border-subtle last:border-0 ${selected?.key === r.key ? 'bg-primary-soft' : ''}`}
                      >
                        <td className="px-4 py-2">
                          <button
                            type="button"
                            aria-pressed={selected?.key === r.key}
                            onClick={() => setSelected(r)}
                            title={r.key}
                            className="text-left font-medium text-text-main hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                          >
                            {r.phrase}
                          </button>
                          {r.sensitive ? (
                            <>
                              {' '}
                              <SensiblePill />
                            </>
                          ) : null}
                        </td>
                        {sets.map((item, i) => {
                          const yes = r.holds(setGrants[i]!);
                          return (
                            <td key={item.key} className="px-3 py-2 text-center">
                              {yes ? (
                                <Check className="mx-auto size-4 text-status-success" aria-hidden="true" />
                              ) : (
                                <span aria-hidden="true" className="text-text-muted">
                                  —
                                </span>
                              )}
                              <span className="sr-only">
                                {item.label}: {yes ? 'sí' : 'no'}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <aside
          aria-label="Quién puede"
          aria-live="polite"
          className="space-y-3 self-start rounded-xl border border-border-subtle bg-surface p-4"
        >
          {selected ? (
            <WhoCan
              row={selected}
              sets={sets.map((item, i) => ({ key: item.key, label: item.label, holds: selected.holds(setGrants[i]!) }))}
              groups={groups.map((item) => {
                const exception = item.mutingSetKey ? mutingOf.get(item.mutingSetKey) : undefined;
                // As the backend: the union of the sets minus the exception, then read with `holds`
                // (so «Abrir» is still held through «Ver en el menú» when only the other key is cut).
                const union = new Set<string>();
                for (const c of item.componentSets) {
                  const idx = sets.findIndex((s) => s.key === c.key);
                  if (idx >= 0) for (const g of setGrants[idx]!) union.add(g);
                }
                const remaining = new Set([...union].filter((g) => !exception?.mutes.includes(g)));
                return {
                  key: item.key,
                  label: item.label,
                  gives: selected.holds(union),
                  remains: selected.holds(remaining),
                  exception,
                  exceptionUnknown: Boolean(item.mutingSetKey) && !mutingOf.has(item.mutingSetKey as string),
                };
              })}
              peopleOf={(setKey) => usage.get(setKey)?.people}
              groupsLoading={groupsQuery.isPending || mutingPending}
              groupsFailed={groupsQuery.isError || mutingFailed}
            />
          ) : (
            <p className="text-sm text-text-muted">Tocá un permiso para ver quién lo tiene.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function WhoCan({
  row,
  sets,
  groups,
  peopleOf,
  groupsLoading,
  groupsFailed,
}: {
  row: CatalogRow;
  sets: { key: string; label: string; holds: boolean }[];
  groups: {
    key: string;
    label: string;
    gives: boolean;
    /** Still held after the group's exception. */
    remains: boolean;
    exception?: { label: string; mutes: string[] };
    exceptionUnknown: boolean;
  }[];
  peopleOf: (setKey: string) => number | undefined;
  groupsLoading: boolean;
  groupsFailed: boolean;
}) {
  const holdingSets = sets.filter((item) => item.holds);
  const candidates = groups.filter((item) => item.gives);
  const holdingGroups = candidates.filter((item) => !item.exceptionUnknown && item.remains);
  const cutGroups = candidates.filter((item) => !item.remains && item.exception);
  const unknown = candidates.filter((item) => item.exceptionUnknown);
  const nobody = holdingSets.length === 0 && holdingGroups.length === 0 && cutGroups.length === 0;

  return (
    <>
      <div>
        <h3 className="text-base font-semibold text-text-main">¿Quién puede {lowerFirst(row.phrase)}?</h3>
        <p className="text-sm text-text-muted">
          {row.app} · {row.object}
        </p>
      </div>
      {row.sensitive ? (
        <p>
          <SensiblePill />
        </p>
      ) : null}

      {holdingSets.length > 0 ? (
        <ul aria-label="Conjuntos que lo dan" className="divide-y divide-border-subtle">
          {holdingSets.map((item) => {
            const n = peopleOf(item.key);
            return (
              <li key={item.key} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <Link
                  href={`/setup/administracion/permission-sets?key=${encodeURIComponent(item.key)}`}
                  className="font-semibold text-primary hover:underline"
                >
                  {item.label}
                </Link>
                {n === undefined ? null : (
                  <span className="text-text-muted">
                    {plural(n, 'persona', 'personas')} {n === 1 ? 'directa' : 'directas'}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {groupsLoading ? (
        <p className="text-sm text-text-muted">Calculando los grupos…</p>
      ) : (
        <>
          {holdingGroups.length > 0 ? (
            <ul aria-label="Grupos que lo dan" className="divide-y divide-border-subtle">
              {holdingGroups.map((item) => (
                <li key={item.key} className="py-1.5 text-sm">
                  <Link
                    href={`/setup/administracion/permission-set-groups?key=${encodeURIComponent(item.key)}`}
                    className="font-semibold text-primary hover:underline"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {cutGroups.length > 0 ? (
            <ul aria-label="Grupos que lo quitan" className="space-y-1 text-sm text-text-muted">
              {cutGroups.map((item) => (
                <li key={item.key}>
                  {item.label} <span>por la excepción «{item.exception?.label}»</span>
                </li>
              ))}
            </ul>
          ) : null}
          {groupsFailed || unknown.length > 0 ? (
            <p role="alert" className="text-sm text-status-danger">
              No pudimos leer todas las excepciones de los grupos: puede haber grupos que lo quiten.
            </p>
          ) : null}
        </>
      )}

      {nobody && !groupsLoading ? (
        <p className="text-sm text-text-muted">Ningún conjunto ni grupo lo da todavía.</p>
      ) : null}
    </>
  );
}
