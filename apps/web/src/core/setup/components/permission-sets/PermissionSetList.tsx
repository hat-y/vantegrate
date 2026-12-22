'use client';

import React, { useMemo } from 'react';
import { Copy, ExternalLink, ShieldCheck, Trash2 } from 'lucide-react';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import { oneOf, useUrlParams, writeUrl } from '../../useUrlState';
import type { PermissionSetDto } from '../../permissions/types';
import {
  CellText,
  SetupEmpty,
  SetupFilter,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  plainDescription,
  setupBtn,
  setupRowLink,
} from '../ui';
import { SETUP_APPS, appsOfGrants, type SetupApp } from './permissionSetMeta';
import { MANAGED_LABEL } from './ManagedBadge';
import { usePermissionSetUsage } from './usePermissionSetUsage';

type PeopleFilter = '' | 'con' | 'sin';
type SortKey = 'n' | 'nz' | 'pm' | 'pl';

/** The four orders, as the table headers show them. */
const SORTS: Record<SortKey, DataTableSort> = {
  n: { key: 'name', direction: 'asc' },
  nz: { key: 'name', direction: 'desc' },
  pm: { key: 'people', direction: 'desc' },
  pl: { key: 'people', direction: 'asc' },
};
/** The words of `?orden=`; by name, the default, is not written. */
const SORT_WORDS: Record<SortKey, string> = { n: '', nz: 'nombre-z', pm: 'mas-personas', pl: 'menos-personas' };
const sortOfWord = (word: string | null): SortKey =>
  (Object.keys(SORT_WORDS) as SortKey[]).find((key) => SORT_WORDS[key] === word) ?? 'n';
const sortKeyOf = (sort: DataTableSort | null): SortKey =>
  sort?.key === 'people' ? (sort.direction === 'desc' ? 'pm' : 'pl') : sort?.direction === 'desc' ? 'nz' : 'n';

export interface PermissionSetListProps {
  sets: PermissionSetDto[];
  onOpen: (set: PermissionSetDto) => void;
  onClone: (set: PermissionSetDto) => void;
  onDelete: (set: PermissionSetDto) => void;
  onCreate: () => void;
  /** A row was pointed at or focused: its set may be opened next. */
  onIntent?: (set: PermissionSetDto) => void;
}

function matches(set: PermissionSetDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    set.label.toLowerCase().includes(q) ||
    (set.description ?? '').toLowerCase().includes(q)
  );
}

const byName = (a: PermissionSetDto, b: PermissionSetDto) =>
  a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });

/** Search, filters, sort and a row menu over the sets; people come from the list response, groups from one request. */
export function PermissionSetList({ sets, onOpen, onClone, onDelete, onCreate, onIntent }: PermissionSetListProps) {
  const params = useUrlParams();
  const query = params.get('q') ?? '';
  // `?en=`: the app. `?app=` belongs to the page of one set.
  const app: SetupApp | '' = SETUP_APPS.find((a) => a.toLowerCase() === params.get('en')) ?? '';
  const people = oneOf<PeopleFilter>(params.get('personas'), ['con', 'sin'], '');
  const sort = sortOfWord(params.get('orden'));
  const setQuery = (q: string) => writeUrl({ q });
  const setApp = (next: string) => writeUrl({ en: next.toLowerCase() });
  const setPeople = (next: string) => writeUrl({ personas: next });
  const setSort = (next: SortKey) => writeUrl({ orden: SORT_WORDS[next] });
  const usage = usePermissionSetUsage(sets);

  const visible = useMemo(() => {
    const rows = sets.filter((s) => {
      if (!matches(s, query)) return false;
      if (app && !appsOfGrants(s.grants).includes(app)) return false;
      if (people) {
        const n = usage.get(s.key)?.people ?? null;
        if (n === null) return false;
        if (people === 'con' ? n === 0 : n > 0) return false;
      }
      return true;
    });
    const count = (s: PermissionSetDto) => usage.get(s.key)?.people ?? -1;
    return rows.sort((a, b) => {
      if (sort === 'nz') return byName(b, a);
      if (sort === 'pm') return count(b) - count(a) || byName(a, b);
      if (sort === 'pl') {
        // Sets whose count is unknown go last, as in «Más personas».
        const ca = count(a) < 0 ? Infinity : count(a);
        const cb = count(b) < 0 ? Infinity : count(b);
        return ca === cb ? byName(a, b) : ca - cb;
      }
      return byName(a, b);
    });
  }, [sets, query, app, people, sort, usage]);

  const filtering = Boolean(query.trim() || app || people);
  const clear = () => writeUrl({ q: null, en: null, personas: null });

  if (sets.length === 0) {
    return (
      <SetupEmpty
        icon={ShieldCheck}
        title="Todavía no hay conjuntos"
        description="Un conjunto agrupa lo que una persona puede ver y hacer. Creá el primero."
        action={
          <button type="button" className={setupBtn} onClick={onCreate}>
            Nuevo conjunto
          </button>
        }
      />
    );
  }

  const appsText = (set: PermissionSetDto) => appsOfGrants(set.grants).join(', ');
  const groupsText = (set: PermissionSetDto) => usage.get(set.key)?.groups.join(', ') ?? '';
  const name = (set: PermissionSetDto) => (
    <span className="block min-w-0">
      <button type="button" onClick={() => onOpen(set)} title={set.label} className={setupRowLink}>
        {set.label}
      </button>
      {set.managedByRepo ? <span className="block text-sm font-normal text-text-muted">{MANAGED_LABEL}</span> : null}
    </span>
  );
  const menu = (set: PermissionSetDto) => (
    <SetupRowMenu
      label={set.label}
      items={[
        { label: 'Abrir', icon: ExternalLink, onSelect: () => onOpen(set) },
        { label: 'Clonar', icon: Copy, onSelect: () => onClone(set) },
        {
          label: 'Eliminar',
          icon: Trash2,
          danger: true,
          disabled: set.managedByRepo === true,
          title: set.managedByRepo ? MANAGED_LABEL : undefined,
          onSelect: () => onDelete(set),
        },
      ]}
    />
  );

  const columns: DataTableColumn<PermissionSetDto>[] = [
    { key: 'name', header: 'Nombre', minWidth: 180, sortable: true, rowHeader: true, cell: name },
    {
      key: 'description',
      header: 'Para qué sirve',
      minWidth: 210,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (set) => {
        const text = plainDescription(set.description);
        return text ? <CellText text={text} lines={2} /> : '—';
      },
    },
    {
      key: 'apps',
      header: 'Apps',
      width: 150,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (set) => (appsText(set) ? <CellText text={appsText(set)} lines={2} /> : '—'),
    },
    {
      key: 'people',
      header: 'Personas',
      width: 138,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (set) => usage.get(set.key)?.people ?? '—',
    },
    {
      key: 'groups',
      header: 'Grupos',
      width: 140,
      cellClassName: 'text-text-muted',
      cell: (set) => (groupsText(set) ? <CellText text={groupsText(set)} /> : '—'),
    },
    {
      key: 'menu',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 76,
      align: 'right',
      cell: menu,
    },
  ];

  return (
    <SetupList
      label="Lista de conjuntos"
      count={`${visible.length} de ${sets.length} conjuntos`}
      filters={
        <>
          <SetupSearch id="ps-list-find" placeholder="Buscar por nombre o descripción" value={query} onChange={setQuery} />
          <SetupFilter
            id="ps-list-app"
            label="App"
            value={app}
            onChange={setApp}
            options={[{ value: '', label: 'Todas' }, ...SETUP_APPS.map((a) => ({ value: a, label: a }))]}
          />
          <SetupFilter
            id="ps-list-people"
            label="Personas"
            value={people}
            onChange={setPeople}
            options={[
              { value: '', label: 'Todos' },
              { value: 'con', label: 'Con personas' },
              { value: 'sin', label: 'Sin personas' },
            ]}
          />
          {/* On a laptop the column headers sort; a phone has no headers. */}
          <SetupFilter
            id="ps-list-sort"
            label="Ordenar por"
            className="md:hidden"
            value={sort}
            onChange={(v) => setSort(v as SortKey)}
            options={[
              { value: 'n', label: 'Nombre (A–Z)' },
              { value: 'nz', label: 'Nombre (Z–A)' },
              { value: 'pm', label: 'Más personas' },
              { value: 'pl', label: 'Menos personas' },
            ]}
          />
          {filtering ? (
            <button type="button" onClick={clear} className={setupBtn}>
              Limpiar filtros
            </button>
          ) : null}
        </>
      }
    >
      <DataTable
        rows={visible}
        columns={columns}
        rowKey={(set) => set.id}
        ariaLabel="Conjuntos de permisos"
        sort={SORTS[sort]}
        onSortChange={(next) => setSort(sortKeyOf(next))}
        onRowClick={onOpen}
        onRowMouseEnter={onIntent}
        rowProps={(set) => ({ onFocus: () => onIntent?.(set) })}
        emptyNode={
          <p className="p-6 text-center text-sm text-text-muted">
            <b className="block text-text-main">No hay conjuntos con ese filtro</b>
            Probá con otra palabra o sacá algún filtro.
          </p>
        }
        renderMobileCard={(set) => (
          <SetupRowCard
            title={name(set)}
            lines={[
              plainDescription(set.description),
              appsText(set) ? `Apps: ${appsText(set)}` : null,
              `Personas: ${usage.get(set.key)?.people ?? '—'}${groupsText(set) ? ` · Grupos: ${groupsText(set)}` : ''}`,
            ]}
            aside={menu(set)}
          />
        )}
      />
    </SetupList>
  );
}
