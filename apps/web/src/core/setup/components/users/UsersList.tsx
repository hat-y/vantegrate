'use client';

import React, { useMemo, useState } from 'react';
import type { AssignableUser } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { NO_ACCESS, userStateLabel, type UserAccess } from '../../users/access';
import { SetupFilter, SetupList, SetupRowCard, SetupSearch, setupBtn, setupRowLink } from '../ui';

const MAX_CHIPS = 3;

type StateFilter = 'all' | 'active' | 'inactive';

function matches(user: AssignableUser, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || user.displayName.toLowerCase().includes(q) || user.email.toLowerCase().includes(q);
}

/** Table of people: name, email, what they hold, state. A row (or its name) opens the detail. */
export function UsersList({
  users,
  access,
  accessFailed,
  onRetryAccess,
  onOpen,
}: {
  users: AssignableUser[];
  access: UserAccess | undefined;
  accessFailed: boolean;
  onRetryAccess: () => void;
  onOpen: (user: AssignableUser) => void;
}) {
  const [query, setQuery] = useState('');
  const [state, setState] = useState<StateFilter>('all');

  const [sort, setSort] = useState<DataTableSort | null>(null);

  const rows = useMemo(() => {
    const found = users.filter(
      (u) => matches(u, query) && (state === 'all' || (state === 'active') === u.isActive),
    );
    if (!sort) return found;
    const text = (u: AssignableUser) =>
      sort.key === 'email' ? u.email : sort.key === 'state' ? userStateLabel(u) : u.displayName;
    const sign = sort.direction === 'asc' ? 1 : -1;
    return found.sort((a, b) => sign * text(a).localeCompare(text(b), 'es', { sensitivity: 'base' }));
  }, [users, query, state, sort]);

  const name = (user: AssignableUser) => (
    <button
      type="button"
      aria-label={`Abrir a ${user.displayName}`}
      onClick={() => onOpen(user)}
      title={user.displayName}
      className={setupRowLink}
    >
      {user.displayName}
    </button>
  );
  const status = (user: AssignableUser) => (
    <StatusBadge status={user.isActive ? 'success' : 'neutral'}>{userStateLabel(user)}</StatusBadge>
  );
  const held = (user: AssignableUser) => {
    if (!access) return <span>{accessFailed ? '—' : 'Cargando…'}</span>;
    const mine = access.byUser[user.id] ?? NO_ACCESS;
    const labels = [...mine.sets, ...mine.groups].map((entry) => entry.label);
    if (labels.length === 0) return <span>Sin conjuntos</span>;
    return (
      <ul aria-label="Conjuntos y grupos" className="flex flex-wrap gap-1.5">
        {labels.slice(0, MAX_CHIPS).map((label, i) => (
          <li
            key={`${label}-${i}`}
            title={label}
            className="max-w-full truncate rounded-md border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs text-text-main"
          >
            {label}
          </li>
        ))}
        {labels.length > MAX_CHIPS ? (
          <li title={labels.slice(MAX_CHIPS).join(', ')} className="rounded-md px-1 py-0.5 text-xs">
            +{labels.length - MAX_CHIPS}
          </li>
        ) : null}
      </ul>
    );
  };

  const columns: DataTableColumn<AssignableUser>[] = [
    { key: 'name', header: 'Nombre', minWidth: 180, sortable: true, cell: name },
    {
      key: 'email',
      header: 'Email',
      minWidth: 220,
      sortable: true,
      cell: (user) => (
        <span className="block truncate text-text-muted" title={user.email}>
          {user.email}
        </span>
      ),
    },
    {
      key: 'sets',
      header: 'Conjuntos',
      minWidth: 240,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: held,
    },
    { key: 'state', header: 'Estado', width: 130, sortable: true, cell: status },
  ];

  return (
    <SetupList
      label="Lista de usuarios"
      count={`${rows.length} de ${users.length} ${users.length === 1 ? 'usuario' : 'usuarios'}`}
      filters={
        <>
          <SetupSearch
            id="users-find"
            label="Buscar usuarios"
            placeholder="Buscar por nombre o email"
            value={query}
            onChange={setQuery}
          />
          <SetupFilter
            id="users-state"
            label="Estado"
            value={state}
            onChange={(v) => setState(v as StateFilter)}
            options={[
              { value: 'all', label: 'Todos' },
              { value: 'active', label: 'Activos' },
              { value: 'inactive', label: 'Inactivos' },
            ]}
          />
        </>
      }
    >
      {accessFailed ? (
        <p
          role="status"
          className="flex flex-wrap items-center gap-3 border-b border-border-subtle px-4 py-3 text-sm text-text-muted"
        >
          No pudimos cargar los conjuntos de cada persona.
          <button type="button" className={setupBtn} onClick={onRetryAccess}>
            Reintentar
          </button>
        </p>
      ) : null}
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(user) => user.id}
        ariaLabel="Usuarios"
        sort={sort}
        onSortChange={setSort}
        onRowClick={onOpen}
        emptyNode={
          <p className="p-6 text-center text-sm text-text-muted">
            {users.length === 0 ? 'Todavía no hay usuarios.' : 'Ninguna persona coincide con la búsqueda.'}
          </p>
        }
        renderMobileCard={(user) => (
          <SetupRowCard title={name(user)} lines={[user.email, held(user)]} aside={status(user)} />
        )}
      />
    </SetupList>
  );
}
