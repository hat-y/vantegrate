'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  grantPermissionSetGroupToUser,
  grantPermissionSetToUser,
  listAssignableUsers,
  listPermissionSetAssignments,
  listPermissionSetGroupAssignments,
  revokePermissionSetFromUser,
  revokePermissionSetGroupFromUser,
} from '../../permissions/client';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import { isAssignableUserRow } from '../../permissions/objectCatalog';
import type { AssignableUserDto, PermissionSetAssignmentDto, SetupApiError } from '../../permissions/types';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupFilter, SetupList, SetupRowCard, SetupSearch, setupBtn, setupBtnPrimary } from '../ui';

type Assignment = Pick<PermissionSetAssignmentDto, 'userId' | 'grantedAt'>;

const EMPTY_ASSIGNMENTS: Assignment[] = [];
const EMPTY_USERS: AssignableUserDto[] = [];

function messageOf(err: unknown, fallback: string): string {
  return err && typeof err === 'object' && 'message' in err ? String((err as SetupApiError).message) : fallback;
}

type Confirm =
  | { kind: 'revoke'; user: AssignableUserDto }
  | { kind: 'bulk-assign'; users: AssignableUserDto[] }
  | { kind: 'bulk-revoke'; users: AssignableUserDto[] };

/** What changes between the people of a set and the people of a group. */
const KIND = {
  set: {
    query: 'permission-set-assignments',
    list: (itemKey: string): Promise<Assignment[]> => listPermissionSetAssignments(itemKey),
    grant: grantPermissionSetToUser,
    revoke: revokePermissionSetFromUser,
    noun: 'este conjunto',
  },
  group: {
    query: 'permission-set-group-assignments',
    list: (itemKey: string): Promise<Assignment[]> => listPermissionSetGroupAssignments(itemKey),
    grant: grantPermissionSetGroupToUser,
    revoke: revokePermissionSetGroupFromUser,
    noun: 'este grupo',
  },
} as const;

/**
 * «Personas» of a set or of a group: who holds it directly. Assigning and removing act at once (they
 * are their own requests, not part of the draft). The list is refreshed after each change; if only
 * that refresh fails, the change is still reported as done.
 */
export function PeopleAssignments({
  kind,
  itemKey,
  itemLabel,
}: {
  kind: 'set' | 'group';
  itemKey: string;
  itemLabel: string;
}) {
  const { toast } = useToast();
  const api = KIND[kind];
  const assignmentsQuery = useQuery({
    queryKey: ['setup', api.query, itemKey],
    queryFn: async () => {
      const [assignments, users] = await Promise.all([api.list(itemKey), listAssignableUsers()]);
      return { assignments, users };
    },
    retry: false,
  });
  const assignments = assignmentsQuery.data?.assignments ?? EMPTY_ASSIGNMENTS;
  const users = assignmentsQuery.data?.users ?? EMPTY_USERS;
  const loading = assignmentsQuery.isPending;

  const [find, setFind] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'activo' | 'inactivo'>('activo');
  const [assignFilter, setAssignFilter] = useState<'all' | 'assigned' | 'unassigned'>('all');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const assignmentByUser = useMemo(() => new Map(assignments.map((a) => [a.userId, a])), [assignments]);

  const visibleUsers = useMemo(() => {
    const q = find.trim().toLowerCase();
    return users.filter((u) => {
      if (!isAssignableUserRow(u)) return false;
      if (statusFilter === 'activo' && !u.isActive) return false;
      if (statusFilter === 'inactivo' && u.isActive) return false;
      const assigned = assignmentByUser.has(u.id);
      if (assignFilter === 'assigned' && !assigned) return false;
      if (assignFilter === 'unassigned' && assigned) return false;
      if (!q) return true;
      return `${u.displayName} ${u.email}`.toLowerCase().includes(q);
    });
  }, [users, find, statusFilter, assignFilter, assignmentByUser]);

  const canSelect = (u: AssignableUserDto) => assignmentByUser.has(u.id) || u.isActive;
  const selectedAssignable = users.filter(
    (u) => selectedIds.has(u.id) && !assignmentByUser.has(u.id) && u.isActive,
  );
  const selectedRevocable = users.filter((u) => selectedIds.has(u.id) && assignmentByUser.has(u.id));

  // A filter that changes what is on screen also clears the selection: nothing is acted on unseen.
  const changeFilter = (apply: () => void) => {
    apply();
    setSelectedIds(new Set());
  };

  const toggleSelected = (userId: string, on: boolean) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(userId);
      else next.delete(userId);
      return next;
    });

  const nameOf = (u: AssignableUserDto) => u.displayName || u.email;

  /** Refreshes the list; a refresh that fails is reported on its own, never as a failed change. */
  const refresh = async () => {
    const result = await assignmentsQuery.refetch();
    if (result.isError) {
      toast({
        title: 'No pudimos actualizar la lista.',
        description: 'El cambio se hizo. Recargá la página para verla al día.',
        type: 'error',
      });
    }
  };

  const assign = async (u: AssignableUserDto) => {
    setBusy(true);
    try {
      await api.grant(u.id, itemKey);
    } catch (err) {
      toast({ title: messageOf(err, `No se pudo asignar a ${nameOf(u)}.`), type: 'error' });
      setBusy(false);
      return;
    }
    toast({ title: `Le asignaste «${itemLabel}» a ${nameOf(u)}.`, type: 'success' });
    await refresh();
    setBusy(false);
  };

  const revoke = async (u: AssignableUserDto) => {
    setBusy(true);
    try {
      await api.revoke(u.id, itemKey);
    } catch (err) {
      toast({ title: messageOf(err, `No se pudo quitar a ${nameOf(u)}.`), type: 'error' });
      setBusy(false);
      return;
    }
    toggleSelected(u.id, false);
    toast({ title: `Le quitaste «${itemLabel}» a ${nameOf(u)}.`, type: 'success' });
    await refresh();
    setBusy(false);
  };

  const bulk = async (action: 'assign' | 'revoke', targets: AssignableUserDto[]) => {
    setBusy(true);
    try {
      let ok = 0;
      const failures: string[] = [];
      for (const u of targets) {
        try {
          if (action === 'assign') await api.grant(u.id, itemKey);
          else await api.revoke(u.id, itemKey);
          ok += 1;
        } catch {
          failures.push(nameOf(u));
        }
      }
      setSelectedIds(new Set());
      const verb = action === 'assign' ? 'asignó' : 'quitó';
      if (failures.length === 0) {
        toast({
          title:
            action === 'assign'
              ? `Le asignaste «${itemLabel}» a ${plural(ok, 'persona', 'personas')}.`
              : `Le quitaste «${itemLabel}» a ${plural(ok, 'persona', 'personas')}.`,
          type: 'success',
        });
      } else {
        toast({
          title: `Se ${verb} a ${ok} de ${targets.length}.`,
          description: `Falló con: ${failures.slice(0, 3).join(', ')}${failures.length > 3 ? '…' : ''}.`,
          type: 'error',
        });
      }
      if (ok > 0) await refresh();
    } catch (err) {
      toast({ title: messageOf(err, 'No se pudo completar la acción. Reintentá.'), type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const onConfirm = () => {
    const current = confirm;
    setConfirm(null);
    if (!current) return;
    if (current.kind === 'revoke') void revoke(current.user);
    else void bulk(current.kind === 'bulk-assign' ? 'assign' : 'revoke', current.users);
  };

  const confirmCopy = (c: Confirm) => {
    if (c.kind === 'revoke') {
      return {
        title: `Quitar «${itemLabel}»`,
        message: `¿Querés quitarle «${itemLabel}» a ${nameOf(c.user)}? Va a perder los permisos que le daba ${api.noun}.`,
        label: 'Quitar',
        destructive: true,
      };
    }
    const n = plural(c.users.length, 'persona', 'personas');
    return c.kind === 'bulk-assign'
      ? {
          title: `Asignar «${itemLabel}»`,
          message: `¿Querés asignarle «${itemLabel}» a ${n}?`,
          label: 'Asignar',
          destructive: false,
        }
      : {
          title: `Quitar «${itemLabel}»`,
          message: `¿Querés quitarle «${itemLabel}» a ${n}? Van a perder los permisos que les daba ${api.noun}.`,
          label: 'Quitar',
          destructive: true,
        };
  };
  const copy = confirm ? confirmCopy(confirm) : null;

  const assignedAt = (u: AssignableUserDto) => {
    const assignment = assignmentByUser.get(u.id);
    return assignment ? formatAuditDate(assignment.grantedAt) : '—';
  };
  const status = (u: AssignableUserDto) => (
    <StatusBadge status={u.isActive ? 'success' : 'neutral'}>{u.isActive ? 'Activo' : 'Inactivo'}</StatusBadge>
  );
  const rowAction = (u: AssignableUserDto) =>
    assignmentByUser.has(u.id) ? (
      <button
        type="button"
        className={`${setupBtn} text-status-danger`}
        disabled={busy}
        onClick={() => setConfirm({ kind: 'revoke', user: u })}
      >
        Quitar
      </button>
    ) : u.isActive ? (
      <button type="button" className={setupBtn} disabled={busy} onClick={() => void assign(u)}>
        Asignar
      </button>
    ) : (
      <span className="text-sm text-text-muted">Usuario inactivo</span>
    );

  const columns: DataTableColumn<AssignableUserDto>[] = [
    {
      key: 'name',
      header: 'Nombre',
      minWidth: 180,
      cell: (u) => (
        <span className="block truncate font-semibold text-text-main" title={u.displayName}>
          {u.displayName}
        </span>
      ),
    },
    {
      key: 'email',
      header: 'Correo',
      minWidth: 200,
      cell: (u) => (
        <span className="block truncate text-text-muted" title={u.email}>
          {u.email}
        </span>
      ),
    },
    { key: 'status', header: 'Estado', width: 104, cell: status },
    {
      key: 'granted',
      header: 'Asignado',
      width: 200,
      cell: (u) => (
        <span className="text-text-muted" suppressHydrationWarning>
          {assignedAt(u)}
        </span>
      ),
    },
    { key: 'action', header: 'Acción', width: 140, align: 'right', cell: rowAction },
  ];

  return (
    <SetupList
      id="personas"
      title="Personas"
      hint={`Quién tiene ${api.noun}. Asignar y quitar se aplica al momento, sin «Guardar cambios».`}
      filters={
        <>
          <SetupSearch
            id="ps-assign-find"
            placeholder="Buscar por nombre o correo"
            value={find}
            disabled={loading}
            onChange={(v) => changeFilter(() => setFind(v))}
          />
          <SetupFilter
            id="ps-assign-status"
            label="Estado"
            value={statusFilter}
            disabled={loading}
            onChange={(v) => changeFilter(() => setStatusFilter(v as typeof statusFilter))}
            options={[
              { value: 'all', label: 'Todos' },
              { value: 'activo', label: 'Activo' },
              { value: 'inactivo', label: 'Inactivo' },
            ]}
          />
          <SetupFilter
            id="ps-assign-state"
            label="Asignación"
            value={assignFilter}
            disabled={loading}
            onChange={(v) => changeFilter(() => setAssignFilter(v as typeof assignFilter))}
            options={[
              { value: 'all', label: 'Todos' },
              { value: 'assigned', label: 'Asignados' },
              { value: 'unassigned', label: 'Sin asignar' },
            ]}
          />
        </>
      }
      bulk={
        selectedIds.size > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-primary-soft px-4 py-3">
            <p className="mr-auto text-sm font-semibold text-text-main">
              {selectedIds.size} {selectedIds.size === 1 ? 'seleccionada' : 'seleccionadas'}
            </p>
            <button
              type="button"
              className={setupBtnPrimary}
              disabled={busy || selectedAssignable.length === 0}
              onClick={() => setConfirm({ kind: 'bulk-assign', users: selectedAssignable })}
            >
              Asignar seleccionadas{selectedAssignable.length > 0 ? ` (${selectedAssignable.length})` : ''}
            </button>
            <button
              type="button"
              className={`${setupBtn} text-status-danger`}
              disabled={busy || selectedRevocable.length === 0}
              onClick={() => setConfirm({ kind: 'bulk-revoke', users: selectedRevocable })}
            >
              Quitar seleccionadas{selectedRevocable.length > 0 ? ` (${selectedRevocable.length})` : ''}
            </button>
            <button type="button" className={setupBtn} disabled={busy} onClick={() => setSelectedIds(new Set())}>
              Limpiar
            </button>
          </div>
        ) : null
      }
      count={
        loading || assignmentsQuery.isError
          ? undefined
          : `${visibleUsers.length} de ${users.length} personas · ${plural(assignments.length, 'asignada', 'asignadas')}`
      }
    >
      {assignmentsQuery.isError ? (
        <div role="alert" className="space-y-3 p-5 text-sm text-status-danger">
          <p>{messageOf(assignmentsQuery.error, 'No se pudieron cargar las personas.')}</p>
          <button type="button" className={setupBtn} onClick={() => void assignmentsQuery.refetch()}>
            Reintentar
          </button>
        </div>
      ) : loading ? (
        <p className="p-5 text-sm text-text-muted">Cargando personas…</p>
      ) : (
        <DataTable
          rows={visibleUsers}
          columns={columns}
          rowKey={(u) => u.id}
          ariaLabel={`Personas a quienes asignar o quitar «${itemLabel}»`}
          selection={{
            selectedIds,
            disabled: busy,
            isRowSelectable: canSelect,
            selectAllLabel: 'Seleccionar todas las visibles',
            selectRowLabel: (u) => `Seleccionar ${u.displayName}`,
            onToggleRow: toggleSelected,
            onToggleAll: (on) =>
              setSelectedIds(new Set(on ? visibleUsers.filter(canSelect).map((u) => u.id) : [])),
          }}
          emptyNode={
            <p className="p-6 text-center text-sm text-text-muted">
              Ninguna persona coincide con la búsqueda o los filtros.
            </p>
          }
          renderMobileCard={(u, { selected, selectable }) => (
            <SetupRowCard
              leading={
                <input
                  type="checkbox"
                  className="size-5 accent-primary"
                  checked={selected}
                  disabled={busy || !selectable}
                  aria-label={`Seleccionar ${u.displayName}`}
                  onChange={(event) => toggleSelected(u.id, event.target.checked)}
                />
              }
              title={u.displayName}
              lines={[
                <span key="email" className="block truncate" title={u.email}>
                  {u.email}
                </span>,
                status(u), assignmentByUser.has(u.id) ? `Asignado: ${assignedAt(u)}` : null,
              ]}
              aside={rowAction(u)}
            />
          )}
        />
      )}

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onCancel={() => setConfirm(null)}
        onConfirm={onConfirm}
        title={copy?.title ?? ''}
        description={`Cambia quién tiene «${itemLabel}».`}
        message={copy?.message}
        confirmLabel={copy?.label}
        destructive={copy?.destructive}
      />
    </SetupList>
  );
}
