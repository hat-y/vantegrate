'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ExternalLink, Minus } from 'lucide-react';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { Avatar } from '@/core/components/ui/Avatar';
import { userMessage } from '@/core/lib/errors/userError';
import { plural } from '../permission-sets/permissionSetMeta';
import {
  SetupFilter,
  PersonLink,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  setupBtn,
  setupBtnPrimary,
  mayLeave,
  type SetupRowMenuItem,
} from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { AssignPeopleModal } from './AssignPeopleModal';
import { nameOf, usePeopleActions } from './usePeopleActions';
import { useGroupPeople, useSetPeople, type SetPerson } from './useSetPeople';

const GROUPS_HREF = '/setup/administracion/permission-set-groups';
type State = 'all' | 'active' | 'inactive';

const SINCE = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' });

const dayOf = (since: string | undefined) => (since ? SINCE.format(new Date(since)) : '—');

const how = ({ direct, since, groups }: SetPerson) =>
  [direct ? `Asignado a la persona${since ? ` el ${dayOf(since)}` : ''}` : null, ...groups.map((g) => `Grupo «${g.label}»`)].filter(Boolean).join(' · ');

/**
 * «Personas» of a set (who has it and how) or of a group (who is in it and since when). Assigning and removing act at once (they are their own
 * requests, not part of the draft); what comes from a group is changed in that group.
 */
export function SetPeople({
  kind = 'set',
  setKey,
  setLabel,
}: {
  kind?: 'set' | 'group';
  setKey: string;
  setLabel: string;
}) {
  const router = useRouter();
  const isGroup = kind === 'group';
  const ofSet = useSetPeople(setKey, !isGroup);
  const ofGroup = useGroupPeople(setKey, isGroup);
  const query = isGroup ? ofGroup : ofSet;
  const actions = usePeopleActions({ kind, itemKey: setKey, itemLabel: setLabel, refetch: query.refetch });
  const [find, setFind] = useState('');
  const [state, setState] = useState<State>('all');
  const [sort, setSort] = useState<DataTableSort | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [assigning, setAssigning] = useState(false);
  const [confirm, setConfirm] = useState<SetPerson['user'][] | null>(null);

  const people = query.data?.people ?? [];
  const q = find.trim().toLowerCase();
  const shown = people.filter(
    ({ user }) =>
      (state === 'all' || (state === 'active') === user.isActive) &&
      (!q || `${user.displayName} ${user.email}`.toLowerCase().includes(q)),
  );
  if (sort) {
    const sign = sort.direction === 'asc' ? 1 : -1;
    shown.sort((a, b) => sign * nameOf(a.user).localeCompare(nameOf(b.user), 'es'));
  }
  const revocable = people.filter((p) => p.direct && selected.has(p.user.id)).map((p) => p.user);

  const filter = (apply: () => void) => {
    apply();
    setSelected(new Set());
  };

  const remove = async (users: SetPerson['user'][]) => {
    setConfirm(null);
    if (users.length === 1) await actions.revoke(users[0]!);
    else await actions.bulk('revoke', users);
    setSelected(new Set());
  };

  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const menu = (p: SetPerson) => {
    const items: SetupRowMenuItem[] = p.groups.map((g) => ({
      label: `Ver el grupo «${g.label}»`,
      icon: ExternalLink,
      onSelect: () => {
        const href = `${GROUPS_HREF}?key=${encodeURIComponent(g.key)}`;
        if (mayLeave(href)) router.push(href);
      },
    }));
    if (p.direct) {
      items.push({ label: 'Quitar', icon: Minus, danger: true, disabled: actions.busy, onSelect: () => setConfirm([p.user]) });
    }
    return <SetupRowMenu label={nameOf(p.user)} items={items} />;
  };
  const identity = ({ user }: SetPerson) => (
    <span className="min-w-0">
      <span className="flex items-center gap-2">
        <span className="flex min-w-0 font-semibold">
          <PersonLink id={user.id} name={nameOf(user)} />
        </span>
        {user.isActive ? null : <StatusBadge status="neutral">Inactivo</StatusBadge>}
      </span>
      <span className="block truncate font-normal text-text-muted" title={user.email}>
        {user.email}
      </span>
    </span>
  );

  const columns: DataTableColumn<SetPerson>[] = [
    {
      key: 'person',
      header: 'Persona',
      minWidth: 240,
      sortable: true,
      rowHeader: true,
      cell: (p) => (
        <span className="flex items-center gap-3">
          <Avatar name={p.user.displayName} email={p.user.email} photoUrl={p.user.photoUrl} />
          {identity(p)}
        </span>
      ),
    },
    isGroup
      ? { key: 'since', header: 'En el grupo desde', minWidth: 160, cellClassName: 'text-text-muted', cell: (p) => dayOf(p.since) }
      : { key: 'how', header: 'Lo tiene por', minWidth: 200, cellClassName: '!whitespace-normal text-text-muted', cell: how },
    {
      key: 'menu',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 76,
      align: 'right',
      cell: menu,
    },
  ];

  if (query.isError) {
    return (
      <LoadFailure
        message={userMessage(query.error, 'No se pudieron cargar las personas.')}
        onRetry={() => void query.refetch()}
      />
    );
  }

  return (
    <>
      <SetupList
        label="Personas"
        filters={
          <>
            <SetupSearch
              id="ps-people-find"
              label="Buscar una persona"
              placeholder="Buscar una persona"
              value={find}
              disabled={query.isPending}
              onChange={(v) => filter(() => setFind(v))}
            />
            <SetupFilter
              id="ps-people-state"
              label="Estado"
              value={state}
              disabled={query.isPending}
              onChange={(v) => filter(() => setState(v as State))}
              options={[
                { value: 'all', label: 'Todos' },
                { value: 'active', label: 'Activos' },
                { value: 'inactive', label: 'Inactivos' },
              ]}
            />
            <button
              type="button"
              className={`${setupBtnPrimary} max-sm:w-full`}
              disabled={query.isPending}
              onClick={() => setAssigning(true)}
            >
              Asignar personas
            </button>
          </>
        }
        bulk={
          selected.size > 0 ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-primary-soft px-4 py-3">
              <p className="mr-auto text-sm font-semibold text-text-main">
                {plural(selected.size, 'seleccionada', 'seleccionadas')}
              </p>
              <button
                type="button"
                className={`${setupBtn} text-status-danger`}
                disabled={actions.busy || revocable.length === 0}
                onClick={() => setConfirm(revocable)}
              >
                Quitar seleccionadas
              </button>
              <button type="button" className={setupBtn} disabled={actions.busy} onClick={() => setSelected(new Set())}>
                Limpiar
              </button>
            </div>
          ) : null
        }
        count={query.isPending ? undefined : `${shown.length} de ${plural(people.length, 'persona', 'personas')}`}
      >
        {query.data?.groupsFailed ? (
          <p role="status" className="border-b border-border-subtle px-4 py-3 text-sm text-text-muted">
            No pudimos ver quién lo tiene por un grupo: acá están las personas asignadas directamente.
          </p>
        ) : null}
        {query.isPending ? (
          <p className="min-h-32 p-5 text-sm text-text-muted">Cargando personas…</p>
        ) : (
          <div className="[&_input[type=checkbox]]:size-6">
            <DataTable
              rows={shown}
              columns={columns}
              rowKey={(p) => p.user.id}
              ariaLabel={isGroup ? `Personas de «${setLabel}»` : `Personas con «${setLabel}»`}
              sort={sort}
              onSortChange={setSort}
              selection={{
                selectedIds: selected,
                disabled: actions.busy,
                isRowSelectable: (p) => p.direct,
                selectAllLabel: 'Seleccionar todas las visibles',
                selectRowLabel: (p) => `Seleccionar ${nameOf(p.user)}`,
                onToggleRow: toggle,
                onToggleAll: (on) => setSelected(new Set(on ? shown.filter((p) => p.direct).map((p) => p.user.id) : [])),
              }}
              emptyNode={
                <p className="p-6 text-center text-sm text-text-muted">
                  {people.length === 0 ? (isGroup ? 'Todavía no hay nadie en el grupo.' : 'Todavía no lo tiene nadie.') : 'Ninguna persona coincide con la búsqueda.'}
                </p>
              }
              renderMobileCard={(p) => (
                <SetupRowCard
                  leading={
                    <span className="flex items-center gap-1">
                      {p.direct ? (
                        <label className="grid size-11 place-items-center">
                          <input
                            type="checkbox"
                            className="accent-primary"
                            aria-label={`Seleccionar ${nameOf(p.user)}`}
                            checked={selected.has(p.user.id)}
                            disabled={actions.busy}
                            onChange={(e) => toggle(p.user.id, e.target.checked)}
                          />
                        </label>
                      ) : null}
                      <Avatar name={p.user.displayName} email={p.user.email} photoUrl={p.user.photoUrl} />
                    </span>
                  }
                  title={identity(p)}
                  lines={[isGroup ? `Desde el ${dayOf(p.since)}` : how(p)]}
                  aside={menu(p)}
                />
              )}
            />
          </div>
        )}
      </SetupList>

      {assigning && query.data ? (
        <AssignPeopleModal
          itemLabel={setLabel}
          candidates={query.data.users.filter((u) => u.isActive && !query.data.direct.has(u.id))}
          busy={actions.busy}
          onClose={() => setAssigning(false)}
          onAssign={(users) => {
            setAssigning(false);
            if (users.length === 1) void actions.assign(users[0]!);
            else void actions.bulk('assign', users);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void remove(confirm ?? [])}
        title={`Quitar «${setLabel}»`}
        description={`Cambia quién tiene «${setLabel}».`}
        message={
          confirm?.length === 1
            ? `¿Querés quitarle «${setLabel}» a ${nameOf(confirm[0]!)}? Va a perder los permisos que le daba este ${isGroup ? 'grupo' : 'conjunto'}.`
            : `¿Querés quitarle «${setLabel}» a ${plural(confirm?.length ?? 0, 'persona', 'personas')}? Van a perder los permisos que les daba este ${isGroup ? 'grupo' : 'conjunto'}.`
        }
        confirmLabel="Quitar"
        destructive
      />
    </>
  );
}
