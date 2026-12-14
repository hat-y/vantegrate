'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  grantPermissionSetGroupToUser,
  listAssignableUsers,
  listPermissionSetGroupAssignments,
  revokePermissionSetGroupFromUser,
} from '../../permissions/client';
import { formatAuditDate } from '../../permissions/formatAuditDate';
import { isAssignableUserRow } from '../../permissions/objectCatalog';
import type {
  AssignableUserDto,
  PermissionSetGroupAssignmentDto,
  SetupApiError,
} from '../../permissions/types';
import { expirationFromDate, formatExpiration } from '../../users/access';
import { plural } from '../permission-sets/permissionSetMeta';
import { SetupSection, setupBtn, setupBtnPrimary, setupInput } from '../ui';

const EMPTY_ASSIGNMENTS: PermissionSetGroupAssignmentDto[] = [];
const EMPTY_USERS: AssignableUserDto[] = [];

function messageOf(err: unknown, fallback: string): string {
  return err && typeof err === 'object' && 'message' in err ? String((err as SetupApiError).message) : fallback;
}

type Confirm =
  | { kind: 'revoke'; user: AssignableUserDto }
  | { kind: 'bulk-assign'; users: AssignableUserDto[] }
  | { kind: 'bulk-revoke'; users: AssignableUserDto[] };

const selectClass =
  'min-h-11 rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary sm:min-h-9';

/**
 * «Personas del grupo (N)»: who holds the group directly. Assigning and removing act at once (they are their own
 * requests, not part of the draft). The list is refreshed after each change; if only that refresh
 * fails, the change is still reported as done.
 */
export function GroupPeopleSection({ groupKey: setKey, groupLabel: setLabel }: { groupKey: string; groupLabel: string }) {
  const { toast } = useToast();
  const assignmentsQuery = useQuery({
    queryKey: ['setup', 'permission-set-group-assignments', setKey],
    queryFn: async () => {
      const [assignments, users] = await Promise.all([
        listPermissionSetGroupAssignments(setKey),
        listAssignableUsers(),
      ]);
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
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const assignmentByUser = useMemo(() => {
    const map = new Map<string, PermissionSetGroupAssignmentDto>();
    for (const a of assignments) map.set(a.userId, a);
    return map;
  }, [assignments]);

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

  const selectableVisible = useMemo(
    () => visibleUsers.filter((u) => assignmentByUser.has(u.id) || u.isActive),
    [visibleUsers, assignmentByUser],
  );
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((u) => selectedIds.has(u.id));
  const selectedAssignable = users.filter(
    (u) => selectedIds.has(u.id) && !assignmentByUser.has(u.id) && u.isActive,
  );
  const selectedRevocable = users.filter((u) => selectedIds.has(u.id) && assignmentByUser.has(u.id));

  // A filter that changes what is on screen also clears the selection: nothing is acted on unseen.
  const changeFilter = (apply: () => void) => {
    apply();
    setSelectedIds(new Set());
  };

  const toggleSelected = (userId: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });

  const toggleSelectAllVisible = () =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const u of selectableVisible) {
        if (allVisibleSelected) next.delete(u.id);
        else next.add(u.id);
      }
      return next;
    });

  const expiration = expires ? expirationFromDate(expires) : null;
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
      await grantPermissionSetGroupToUser(u.id, setKey, expiration);
    } catch (err) {
      toast({ title: messageOf(err, `No se pudo asignar a ${nameOf(u)}.`), type: 'error' });
      setBusy(false);
      return;
    }
    toast({
      title: `Le asignaste «${setLabel}» a ${nameOf(u)}.`,
      description: expiration ? `Vence el ${formatExpiration(expiration)}.` : undefined,
      type: 'success',
    });
    await refresh();
    setBusy(false);
  };

  const revoke = async (u: AssignableUserDto) => {
    setBusy(true);
    try {
      await revokePermissionSetGroupFromUser(u.id, setKey);
    } catch (err) {
      toast({ title: messageOf(err, `No se pudo quitar a ${nameOf(u)}.`), type: 'error' });
      setBusy(false);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(u.id);
      return next;
    });
    toast({ title: `Le quitaste «${setLabel}» a ${nameOf(u)}.`, type: 'success' });
    await refresh();
    setBusy(false);
  };

  const bulk = async (kind: 'assign' | 'revoke', targets: AssignableUserDto[]) => {
    setBusy(true);
    try {
      let ok = 0;
      const failures: string[] = [];
      for (const u of targets) {
        try {
          if (kind === 'assign') await grantPermissionSetGroupToUser(u.id, setKey, expiration);
          else await revokePermissionSetGroupFromUser(u.id, setKey);
          ok += 1;
        } catch {
          failures.push(nameOf(u));
        }
      }
      setSelectedIds(new Set());
      const verb = kind === 'assign' ? 'asignó' : 'quitó';
      if (failures.length === 0) {
        toast({
          title:
            kind === 'assign'
              ? `Le asignaste «${setLabel}» a ${plural(ok, 'persona', 'personas')}.`
              : `Le quitaste «${setLabel}» a ${plural(ok, 'persona', 'personas')}.`,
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
        title: `Quitar «${setLabel}»`,
        message: `¿Querés quitarle «${setLabel}» a ${nameOf(c.user)}? Va a perder los permisos que le daba este grupo.`,
        label: 'Quitar',
        destructive: true,
      };
    }
    const n = plural(c.users.length, 'persona', 'personas');
    return c.kind === 'bulk-assign'
      ? {
          title: `Asignar «${setLabel}»`,
          message: `¿Querés asignarle «${setLabel}» a ${n}?${expiration ? ` Vence el ${formatExpiration(expiration)}.` : ''}`,
          label: 'Asignar',
          destructive: false,
        }
      : {
          title: `Quitar «${setLabel}»`,
          message: `¿Querés quitarle «${setLabel}» a ${n}? Van a perder los permisos que les daba este grupo.`,
          label: 'Quitar',
          destructive: true,
        };
  };
  const copy = confirm ? confirmCopy(confirm) : null;

  return (
    <SetupSection
      id="personas-del-grupo"
      title={loading || assignmentsQuery.isError ? 'Personas del grupo' : `Personas del grupo (${assignments.length})`}
      hint="Quién tiene este grupo. Asignar y quitar se aplica al momento, sin «Guardar cambios»."
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1 sm:max-w-sm">
          <label htmlFor="psg-assign-find" className="mb-1 block text-sm font-semibold text-text-main">
            Buscar
          </label>
          <input
            id="psg-assign-find"
            type="search"
            value={find}
            onChange={(e) => changeFilter(() => setFind(e.target.value))}
            disabled={loading}
            placeholder="Buscar por nombre o correo"
            className={setupInput}
          />
        </div>
        <div>
          <label htmlFor="psg-assign-status" className="mb-1 block text-sm font-semibold text-text-main">
            Estado
          </label>
          <select
            id="psg-assign-status"
            value={statusFilter}
            onChange={(e) => changeFilter(() => setStatusFilter(e.target.value as typeof statusFilter))}
            disabled={loading}
            className={selectClass}
          >
            <option value="all">Todos</option>
            <option value="activo">Activo</option>
            <option value="inactivo">Inactivo</option>
          </select>
        </div>
        <div>
          <label htmlFor="psg-assign-state" className="mb-1 block text-sm font-semibold text-text-main">
            Asignación
          </label>
          <select
            id="psg-assign-state"
            value={assignFilter}
            onChange={(e) => changeFilter(() => setAssignFilter(e.target.value as typeof assignFilter))}
            disabled={loading}
            className={selectClass}
          >
            <option value="all">Todos</option>
            <option value="assigned">Asignados</option>
            <option value="unassigned">Sin asignar</option>
          </select>
        </div>
        <div>
          <label htmlFor="psg-assign-expires" className="mb-1 block text-sm font-semibold text-text-main">
            Vence (opcional)
          </label>
          <input
            id="psg-assign-expires"
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            disabled={loading}
            aria-describedby="psg-assign-expires-hint"
            className={`${setupInput} w-auto`}
          />
        </div>
      </div>
      <p id="psg-assign-expires-hint" className="text-sm text-text-muted">
        La fecha de vencimiento se usa en las próximas asignaciones. Sin fecha, el grupo no vence.
      </p>

      {selectedIds.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-primary-soft p-3">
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
      ) : null}

      {assignmentsQuery.isError ? (
        <div role="alert" className="space-y-3 rounded-xl border border-status-danger/40 bg-status-danger/10 p-4 text-sm text-status-danger">
          <p>{messageOf(assignmentsQuery.error, 'No se pudieron cargar las personas.')}</p>
          <button type="button" className={setupBtn} onClick={() => void assignmentsQuery.refetch()}>
            Reintentar
          </button>
        </div>
      ) : loading ? (
        <p className="text-sm text-text-muted">Cargando personas…</p>
      ) : visibleUsers.length === 0 ? (
        <p className="py-6 text-center text-sm text-text-muted">Ninguna persona coincide con la búsqueda o los filtros.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Personas a quienes asignar o quitar este grupo de conjuntos</caption>
            <thead>
              <tr className="border-b border-border-subtle text-xs font-medium text-text-muted">
                <th scope="col" className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={busy || selectableVisible.length === 0}
                    onChange={toggleSelectAllVisible}
                    aria-label="Seleccionar todas las visibles"
                    className="size-4 accent-primary"
                  />
                </th>
                <th scope="col" className="px-3 py-2">Nombre</th>
                <th scope="col" className="px-3 py-2">Correo</th>
                <th scope="col" className="px-3 py-2">Estado</th>
                <th scope="col" className="px-3 py-2">Asignado</th>
                <th scope="col" className="px-3 py-2 text-right">Acción</th>
              </tr>
            </thead>
            <tbody>
              {visibleUsers.map((u) => {
                const assignment = assignmentByUser.get(u.id);
                const canSelect = Boolean(assignment) || u.isActive;
                return (
                  <tr key={u.id} className="border-b border-border-subtle last:border-0">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(u.id)}
                        disabled={busy || !canSelect}
                        onChange={() => toggleSelected(u.id)}
                        aria-label={`Seleccionar ${u.displayName}`}
                        className="size-4 accent-primary"
                      />
                    </td>
                    <td className="px-3 py-2 font-semibold text-text-main">{u.displayName}</td>
                    <td className="max-w-[12rem] truncate px-3 py-2 font-mono text-xs text-text-muted" title={u.email}>
                      {u.email}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={u.isActive ? 'success' : 'neutral'}>
                        {u.isActive ? 'Activo' : 'Inactivo'}
                      </StatusBadge>
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {assignment ? (
                        <span suppressHydrationWarning>
                          {formatAuditDate(assignment.grantedAt)}
                          {assignment.expirationDate ? (
                            <span className="block">Vence el {formatExpiration(assignment.expirationDate)}</span>
                          ) : null}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {assignment ? (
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
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-sm text-text-muted">
        {visibleUsers.length} de {users.length} personas
        {selectedIds.size > 0 ? ` · ${selectedIds.size} ${selectedIds.size === 1 ? 'seleccionada' : 'seleccionadas'}` : ''}
      </p>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onCancel={() => setConfirm(null)}
        onConfirm={onConfirm}
        title={copy?.title ?? ''}
        description={`Cambia quién está en «${setLabel}».`}
        message={copy?.message}
        confirmLabel={copy?.label}
        destructive={copy?.destructive}
      />
    </SetupSection>
  );
}
