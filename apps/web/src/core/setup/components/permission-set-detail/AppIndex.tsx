'use client';

import React from 'react';
import { ChevronRight } from 'lucide-react';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import { SetupFilter, SetupList, SetupRowCard, SetupSearch, setupRowLink } from '../ui';
import { AppMark } from './AppMark';
import { foundInside, matches, type AppEntry } from './catalogue';
import type { AppStats } from './controls';

export type AccessFilter = 'all' | 'with' | 'without' | 'sensitive';
export type IndexView = { query: string; access: AccessFilter; sort: DataTableSort | null };

export type AppRow = { app: AppEntry; stats: AppStats; dirty: boolean };

const FOUND_SHOWN = 3;

function Badge({ access }: { access: AppStats['access'] }) {
  return (
    <span
      className={`rounded-md border border-border-subtle px-2 py-0.5 text-xs font-semibold ${
        access === 'Sin acceso' ? 'bg-surface-alt text-text-muted' : 'bg-primary-soft text-primary'
      }`}
    >
      {access}
    </span>
  );
}

/** One row per app; the search also looks at the screens, data, fields and actions inside. */
export function AppIndex({
  rows,
  view,
  onViewChange,
  onOpen,
}: {
  rows: ReadonlyArray<AppRow>;
  view: IndexView;
  onViewChange: (next: IndexView) => void;
  onOpen: (app: string) => void;
}) {
  const { query, access, sort } = view;
  const searching = query.trim() !== '';
  const shown = rows.filter(({ app, stats }) => {
    if (searching && !matches(query, app.label) && foundInside(app, query).length === 0) return false;
    if (access === 'with') return stats.access !== 'Sin acceso';
    if (access === 'without') return stats.access === 'Sin acceso';
    if (access === 'sensitive') return stats.sensitive > 0;
    return true;
  });
  if (sort) {
    const sign = sort.direction === 'asc' ? 1 : -1;
    shown.sort((a, b) => sign * a.app.label.localeCompare(b.app.label, 'es'));
  }

  const name = ({ app, dirty }: AppRow) => {
    const found = searching ? foundInside(app, query) : [];
    return (
      <span className="min-w-0">
        <button type="button" className={`${setupRowLink} min-w-11`} onClick={() => onOpen(app.id)}>
          {app.label}
        </button>
        {dirty ? <span className="block text-xs text-text-muted">Con cambios sin guardar</span> : null}
        {found.length > 0 ? (
          <span className="block whitespace-normal text-xs text-text-muted">
            Encontrado: {found.slice(0, FOUND_SHOWN).join(', ')}
            {found.length > FOUND_SHOWN ? ` y ${found.length - FOUND_SHOWN} más` : ''}
          </span>
        ) : null}
      </span>
    );
  };

  const columns: DataTableColumn<AppRow>[] = [
    {
      key: 'app',
      header: 'App',
      minWidth: 180,
      sortable: true,
      rowHeader: true,
      cell: (row) => (
        <span className="flex items-center gap-3">
          <AppMark id={row.app.id} label={row.app.label} />
          {name(row)}
        </span>
      ),
    },
    { key: 'screens', header: 'Pantallas', width: 110, cellClassName: 'tabular-nums text-text-muted', cell: (r) => r.stats.screens },
    { key: 'data', header: 'Datos', minWidth: 160, cellClassName: '!whitespace-normal text-text-muted', cell: (r) => r.stats.data },
    { key: 'actions', header: 'Acciones', width: 110, cellClassName: 'tabular-nums text-text-muted', cell: (r) => r.stats.actions },
    { key: 'access', header: 'Acceso', width: 124, cell: (r) => <Badge access={r.stats.access} /> },
    {
      key: 'open',
      header: 'Abrir',
      headerNode: <span className="sr-only">Abrir</span>,
      width: 56,
      align: 'right',
      cell: () => <ChevronRight className="ml-auto size-4 text-text-muted" aria-hidden="true" />,
    },
  ];

  return (
    <SetupList
      label="Permisos por app"
      count={`${shown.length} de ${rows.length} apps`}
      filters={
        <>
          <SetupSearch
            id="ps-app-find"
            label="Buscar app, pantalla o permiso"
            placeholder="Buscar app, pantalla o permiso"
            value={query}
            onChange={(next) => onViewChange({ ...view, query: next })}
          />
          <SetupFilter
            id="ps-app-access"
            label="Acceso"
            value={access}
            onChange={(next) => onViewChange({ ...view, access: next as AccessFilter })}
            options={[
              { value: 'all', label: 'Todas' },
              { value: 'with', label: 'Con acceso' },
              { value: 'without', label: 'Sin acceso' },
              { value: 'sensitive', label: 'Con permisos delicados' },
            ]}
          />
        </>
      }
    >
      <DataTable
        rows={shown}
        columns={columns}
        rowKey={(r) => r.app.id}
        ariaLabel="Apps"
        sort={sort}
        onSortChange={(next) => onViewChange({ ...view, sort: next })}
        onRowClick={(r) => onOpen(r.app.id)}
        emptyNode={
          <p className="p-6 text-center text-sm text-text-muted">
            <b className="block text-text-main">No encontramos nada con eso</b>
            Probá con otra palabra o sacá el filtro.
          </p>
        }
        renderMobileCard={(row) => (
          <SetupRowCard
            leading={<AppMark id={row.app.id} label={row.app.label} />}
            title={name(row)}
            lines={[
              [
                row.stats.screens !== '—' ? `Pantallas: ${row.stats.screens}` : null,
                row.stats.actions !== '—' ? `Acciones: ${row.stats.actions}` : null,
              ]
                .filter(Boolean)
                .join(' · '),
            ]}
            aside={<Badge access={row.stats.access} />}
          />
        )}
      />
    </SetupList>
  );
}
