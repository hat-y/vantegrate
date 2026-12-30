'use client';

import React, { useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { Avatar } from '@/core/components/ui/Avatar';
import { useUrlParams, useUrlSort, writeUrl } from '../../useUrlState';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { lastSignInWords } from '@/core/account/when';
import { NO_ACCESS, userStateLabel, type UserAccess } from '../../users/access';
import {
  SetupFilter,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  setupBtn,
  setupRowLink,
} from '../ui';

const MAX_CHIPS = 3;

type StateFilter = 'all' | 'active' | 'inactive';
/** The words of `?estado=`. */
const STATE_WORDS: Record<string, StateFilter> = { activos: 'active', inactivos: 'inactive' };
const SORT_WORDS = { persona: 'name', estado: 'state', ingreso: 'lastLogin' } as const;

function matches(user: AssignableUser, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || user.displayName.toLowerCase().includes(q) || user.email.toLowerCase().includes(q);
}

/** Whether the person holds the set or group of a `set:<key>` / `group:<key>` filter value. */
function holds(access: UserAccess | undefined, userId: string, filter: string): boolean {
  if (filter === 'all') return true;
  const mine = access?.byUser[userId] ?? NO_ACCESS;
  const [kind, key] = [filter.slice(0, filter.indexOf(':')), filter.slice(filter.indexOf(':') + 1)];
  return (kind === 'set' ? mine.sets : mine.groups).some((entry) => entry.key === key);
}

/** Table of people: who, what they hold, state. A row (or its name) opens the detail. */
export function UsersList({
  users,
  access,
  accessFailed,
  onRetryAccess,
  onOpen,
  onIntent,
}: {
  users: AssignableUser[];
  access: UserAccess | undefined;
  accessFailed: boolean;
  onRetryAccess: () => void;
  onOpen: (user: AssignableUser) => void;
  /** A row was pointed at or focused: its person may be opened next. */
  onIntent?: (user: AssignableUser) => void;
}) {
  const params = useUrlParams();
  const query = params.get('q') ?? '';
  const state = STATE_WORDS[params.get('estado') ?? ''] ?? 'all';
  const wanted = params.get('conjunto') ?? '';
  // A set or group that is not there (deleted, mistyped) filters nothing.
  const known = access
    ? access.sets.some((s) => wanted === `set:${s.key}`) || access.groups.some((g) => wanted === `group:${g.key}`)
    : !accessFailed && /^(set|group):./.test(wanted);
  const heldFilter = known ? wanted : 'all';
  const narrowed = query.trim() !== '' || state !== 'all' || heldFilter !== 'all';
  const setQuery = (q: string) => writeUrl({ q });
  // The button goes away under its own press: the focus moves to the search box first.
  const clearSearch = () => {
    document.getElementById('users-find')?.focus();
    writeUrl({ q: null, estado: null, conjunto: null });
  };
  const setState = (next: string) =>
    writeUrl({ estado: Object.keys(STATE_WORDS).find((word) => STATE_WORDS[word] === next) ?? null });
  const setHeld = (next: string) => writeUrl({ conjunto: next === 'all' ? null : next });
  const [sort, setSort] = useUrlSort(SORT_WORDS);
  const sortKey = sort?.key;
  const sortDirection = sort?.direction;

  const rows = useMemo(() => {
    const found = users.filter(
      (u) =>
        matches(u, query) && (state === 'all' || (state === 'active') === u.isActive) && holds(access, u.id, heldFilter),
    );
    if (!sortKey) return found;
    // An instant in ISO UTC sorts as text; who never signed in is the oldest.
    const text = (u: AssignableUser) =>
      sortKey === 'lastLogin' ? (u.lastLoginAt ?? '') : sortKey === 'state' ? userStateLabel(u) : u.displayName;
    const sign = sortDirection === 'asc' ? 1 : -1;
    return found.sort((a, b) => sign * text(a).localeCompare(text(b), 'es', { sensitivity: 'base' }));
  }, [users, query, state, heldFilter, access, sortKey, sortDirection]);

  const name = (user: AssignableUser) => (
    <button
      type="button"
      aria-label={`Abrir a ${user.displayName}`}
      onClick={() => onOpen(user)}
      title={user.displayName}
      className={`${setupRowLink} min-w-11`}
    >
      {user.displayName}
    </button>
  );
  const status = (user: AssignableUser) => (
    <StatusBadge status={user.isActive ? 'primary' : 'neutral'}>{userStateLabel(user)}</StatusBadge>
  );
  const held = (user: AssignableUser) => {
    if (!access) return <span>{accessFailed ? '—' : 'Cargando…'}</span>;
    const mine = access.byUser[user.id] ?? NO_ACCESS;
    const labels = [...mine.sets, ...mine.groups].map((entry) => entry.label);
    if (labels.length === 0) return <span>Sin conjuntos</span>;
    return (
      <ul aria-label="Conjuntos y grupos" className="flex flex-wrap gap-x-1">
        {labels.slice(0, MAX_CHIPS).map((label, i) => (
          <li
            key={`${label}-${i}`}
            title={label}
            className="max-w-full truncate [&:not(:last-child)]:after:content-[',']"
          >
            {label}
          </li>
        ))}
        {labels.length > MAX_CHIPS ? <li title={labels.slice(MAX_CHIPS).join(', ')}>+{labels.length - MAX_CHIPS}</li> : null}
      </ul>
    );
  };
  const avatar = (user: AssignableUser) => (
    <Avatar name={user.displayName} email={user.email} photoUrl={user.photoUrl} />
  );
  const address = (user: AssignableUser) => (
    <span className="block truncate text-text-muted" title={user.email}>
      {user.email}
    </span>
  );

  const columns: DataTableColumn<AssignableUser>[] = [
    {
      key: 'name',
      header: 'Persona',
      minWidth: 240,
      sortable: true,
      cell: (user) => (
        <div className="flex items-center gap-3">
          {avatar(user)}
          <div className="min-w-0">
            {name(user)}
            {address(user)}
          </div>
        </div>
      ),
    },
    {
      key: 'sets',
      header: 'Conjuntos',
      minWidth: 200,
      cellClassName: '!whitespace-normal text-text-muted',
      cell: held,
    },
    {
      key: 'lastLogin',
      header: 'Último ingreso',
      width: 168,
      sortable: true,
      cellClassName: 'text-text-muted',
      cell: (user) => lastSignInWords(user.lastLoginAt),
    },
    { key: 'state', header: 'Estado', width: 130, sortable: true, cell: status },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 76,
      align: 'right',
      cell: (user) => (
        <SetupRowMenu
          label={user.displayName}
          items={[{ label: 'Ver', icon: ExternalLink, onSelect: () => onOpen(user) }]}
        />
      ),
    },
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
            placeholder="Buscar por nombre o correo"
            value={query}
            onChange={setQuery}
          />
          <SetupFilter
            id="users-state"
            label="Estado"
            value={state}
            onChange={setState}
            options={[
              { value: 'all', label: 'Todos' },
              { value: 'active', label: 'Activos' },
              { value: 'inactive', label: 'Inactivos' },
            ]}
          />
          <SetupFilter
            id="users-set"
            label="Conjunto"
            value={heldFilter}
            disabled={!access}
            onChange={setHeld}
            options={[
              { value: 'all', label: 'Todos' },
              ...(access?.sets ?? []).map((s) => ({ value: `set:${s.key}`, label: s.label })),
              ...(access?.groups ?? []).map((g) => ({ value: `group:${g.key}`, label: g.label })),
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
        onRowMouseEnter={onIntent}
        rowProps={(user) => ({ onFocus: () => onIntent?.(user) })}
        emptyNode={
          users.length === 0 || (!access && heldFilter !== 'all') ? (
            <p className="p-6 text-center text-sm text-text-muted">
              {users.length === 0 ? 'Todavía no hay usuarios.' : 'Cargando…'}
            </p>
          ) : (
            <div className="flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-sm text-text-muted">Ninguna persona coincide con la búsqueda.</p>
              {narrowed ? (
                <button type="button" className={setupBtn} onClick={clearSearch}>
                  Quitar búsqueda y filtros
                </button>
              ) : null}
            </div>
          )
        }
        renderMobileCard={(user) => (
          <SetupRowCard
            leading={avatar(user)}
            title={name(user)}
            lines={[address(user), held(user), `Último ingreso: ${lastSignInWords(user.lastLoginAt)}`]}
            aside={status(user)}
          />
        )}
      />
    </SetupList>
  );
}
