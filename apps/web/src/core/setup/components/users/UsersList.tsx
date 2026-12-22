'use client';

import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { AssignableUser } from '@vantegrate/api-types';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { NO_ACCESS, userStateLabel, type UserAccess } from '../../users/access';
import {
  CellText,
  setupBtn,
  setupCol,
  setupStack,
  setupInput,
  setupTable,
  setupTd,
  setupTdName,
  setupTh,
} from '../ui';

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

  const rows = useMemo(
    () =>
      users.filter(
        (u) => matches(u, query) && (state === 'all' || (state === 'active') === u.isActive),
      ),
    [users, query, state],
  );

  return (
    <section aria-label="Lista de usuarios" className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative min-w-60 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Buscar usuarios"
            placeholder="Buscar por nombre o email"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${setupInput} pl-9`}
          />
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="users-state" className="text-sm font-semibold text-text-main">
            Estado
          </label>
          <select
            id="users-state"
            value={state}
            onChange={(e) => setState(e.target.value as StateFilter)}
            className={`${setupInput} w-auto`}
          >
            <option value="all">Todos</option>
            <option value="active">Activos</option>
            <option value="inactive">Inactivos</option>
          </select>
        </div>
      </div>

      {accessFailed ? (
        <p role="status" className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
          No pudimos cargar los conjuntos de cada persona.
          <button type="button" className={setupBtn} onClick={onRetryAccess}>
            Reintentar
          </button>
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-muted">
          {users.length === 0
            ? 'Todavía no hay usuarios.'
            : 'Ninguna persona coincide con la búsqueda.'}
        </p>
      ) : (
        <div className="relative overflow-x-auto rounded-xl border border-border-subtle bg-surface">
          <table className={`${setupTable} ${setupStack.table} md:min-w-[48rem]`}>
            <caption className="sr-only">Usuarios</caption>
            <colgroup className={setupStack.wide}>
              <col className="w-[24%]" />
              <col className={setupCol.email} />
              <col />
              <col className={setupCol.status} />
            </colgroup>
            <thead className={setupStack.wide}>
              <tr className="border-b border-border-subtle bg-surface-alt">
                {['Nombre', 'Email', 'Conjuntos', 'Estado'].map((h) => (
                  <th key={h} scope="col" className={setupTh}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className={`divide-y divide-border-subtle ${setupStack.body}`}>
              {rows.map((user) => {
                const held = access?.byUser[user.id] ?? NO_ACCESS;
                const labels = [...held.sets, ...held.groups].map((e) => e.label);
                return (
                  <tr
                    key={user.id}
                    onClick={() => onOpen(user)}
                    className={`cursor-pointer hover:bg-surface-alt max-md:px-4 ${setupStack.row}`}
                  >
                    <td className={`${setupTdName} font-semibold ${setupStack.cell}`}>
                      <button
                        type="button"
                        aria-label={`Abrir a ${user.displayName}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(user);
                        }}
                        title={user.displayName}
                        className="block max-w-full rounded-sm text-left font-semibold hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      >
                        <span className="line-clamp-2 break-words">{user.displayName}</span>
                      </button>
                    </td>
                    <td className={`${setupTd} ${setupStack.cell}`}>
                      <CellText text={user.email} />
                    </td>
                    <td className={`${setupTd} ${setupStack.cell}`}>
                      {!access ? (
                        <span className="text-text-muted">{accessFailed ? '—' : 'Cargando…'}</span>
                      ) : labels.length === 0 ? (
                        <span className="text-text-muted">Sin conjuntos</span>
                      ) : (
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
                            <li
                              title={labels.slice(MAX_CHIPS).join(', ')}
                              className="rounded-md px-1 py-0.5 text-xs text-text-muted"
                            >
                              +{labels.length - MAX_CHIPS}
                            </li>
                          ) : null}
                        </ul>
                      )}
                    </td>
                    <td className={`${setupTd} ${setupStack.action}`}>
                      <StatusBadge status={user.isActive ? 'success' : 'neutral'}>
                        {userStateLabel(user)}
                      </StatusBadge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
