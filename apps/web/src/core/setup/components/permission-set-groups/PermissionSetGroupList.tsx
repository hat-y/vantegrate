'use client';

import React, { useMemo } from 'react';
import { Copy, ExternalLink, Trash2, Users } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { useUrlParams, useUrlSort, writeUrl } from '../../useUrlState';
import type { PermissionSetGroupDto } from '../../permissions/types';
import {
  CellText,
  SetupEmpty,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  plainDescription,
  setupBtn,
  setupRowLink,
} from '../ui';

function matches(group: PermissionSetGroupDto, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || group.label.toLowerCase().includes(q) || (group.description ?? '').toLowerCase().includes(q);
}

const SORT_WORDS = { nombre: 'name', conjuntos: 'sets', personas: 'people' } as const;

const setNames = (group: PermissionSetGroupDto) => group.componentSets.map((c) => c.label || c.key).join(', ');

/** The groups, with the same search, table and row menu as the sets. */
export function PermissionSetGroupList({
  groups,
  onOpen,
  onClone,
  onDelete,
  onCreate,
  onIntent,
}: {
  groups: PermissionSetGroupDto[];
  onOpen: (group: PermissionSetGroupDto) => void;
  onClone: (group: PermissionSetGroupDto) => void;
  onDelete: (group: PermissionSetGroupDto) => void;
  onCreate: () => void;
  /** A row was pointed at or focused: its group may be opened next. */
  onIntent?: (group: PermissionSetGroupDto) => void;
}) {
  const query = useUrlParams().get('q') ?? '';
  const setQuery = (q: string) => writeUrl({ q });
  const [sort, setSort] = useUrlSort(SORT_WORDS);
  const sortKey = sort?.key;
  const sortDirection = sort?.direction;

  const visible = useMemo(() => {
    const found = groups.filter((group) => matches(group, query));
    if (!sortKey) return found;
    const sign = sortDirection === 'asc' ? 1 : -1;
    const byName = (a: PermissionSetGroupDto, b: PermissionSetGroupDto) =>
      a.label.localeCompare(b.label, 'es', { sensitivity: 'base' });
    const count = (group: PermissionSetGroupDto) =>
      sortKey === 'sets' ? group.componentSets.length : (group.peopleAssigned ?? -1);
    return found.sort((a, b) =>
      sortKey === 'name' ? sign * byName(a, b) : sign * (count(a) - count(b)) || byName(a, b),
    );
  }, [groups, query, sortKey, sortDirection]);

  if (groups.length === 0) {
    return (
      <SetupEmpty
        icon={Users}
        title="Todavía no hay grupos"
        description="Creá uno para dar varios conjuntos de permisos juntos a un equipo."
        action={
          <button type="button" className={setupBtn} onClick={onCreate}>
            Nuevo grupo
          </button>
        }
      />
    );
  }

  const name = (group: PermissionSetGroupDto) => (
    <button type="button" onClick={() => onOpen(group)} title={group.label} className={setupRowLink}>
      {group.label}
    </button>
  );
  const menu = (group: PermissionSetGroupDto) => (
    <SetupRowMenu
      label={group.label}
      items={[
        { label: 'Abrir', icon: ExternalLink, onSelect: () => onOpen(group) },
        { label: 'Clonar', icon: Copy, onSelect: () => onClone(group) },
        { label: 'Eliminar', icon: Trash2, danger: true, onSelect: () => onDelete(group) },
      ]}
    />
  );

  const columns: DataTableColumn<PermissionSetGroupDto>[] = [
    { key: 'name', header: 'Nombre', minWidth: 200, sortable: true, rowHeader: true, cell: name },
    {
      key: 'description',
      header: 'Para qué sirve',
      minWidth: 260,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (group) => {
        const text = plainDescription(group.description);
        return text ? <CellText text={text} lines={2} /> : '—';
      },
    },
    {
      key: 'sets',
      header: 'Conjuntos',
      minWidth: 200,
      sortable: true,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: (group) => (setNames(group) ? <CellText text={setNames(group)} lines={2} /> : '—'),
    },
    {
      key: 'people',
      header: 'Personas',
      width: 138,
      align: 'right',
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (group) => group.peopleAssigned ?? '—',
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
      label="Lista de grupos"
      count={`${visible.length} de ${groups.length} ${groups.length === 1 ? 'grupo' : 'grupos'}`}
      filters={
        <SetupSearch id="psg-list-find" placeholder="Buscar por nombre o descripción" value={query} onChange={setQuery} />
      }
    >
      <DataTable
        rows={visible}
        columns={columns}
        rowKey={(group) => group.id}
        ariaLabel="Grupos de conjuntos"
        sort={sort}
        onSortChange={setSort}
        onRowClick={onOpen}
        onRowMouseEnter={onIntent}
        rowProps={(group) => ({ onFocus: () => onIntent?.(group) })}
        emptyNode={
          <p className="p-6 text-center text-sm text-text-muted">Ningún grupo coincide con “{query}”.</p>
        }
        renderMobileCard={(group) => (
          <SetupRowCard
            title={name(group)}
            lines={[
              plainDescription(group.description),
              `Conjuntos: ${setNames(group) || 'ninguno'}`,
              `Personas: ${group.peopleAssigned ?? '—'}`,
            ]}
            aside={menu(group)}
          />
        )}
      />
    </SetupList>
  );
}
