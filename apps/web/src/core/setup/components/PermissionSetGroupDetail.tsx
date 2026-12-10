'use client';

import React, { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  addPermissionSetToGroup,
  createMutingSet,
  deleteMutingSet,
  getMutingSet,
  grantPermissionSetGroupToUser,
  listAssignableUsers,
  listPermissionSetGroupAssignments,
  listPermissionSets,
  removePermissionSetFromGroup,
  revokePermissionSetGroupFromUser,
  updateMutingSet,
  updatePermissionSetGroup,
} from '../permissions/client';
import type {
  AssignableUserDto,
  PermissionSetDto,
  PermissionSetGroupAssignmentDto,
  PermissionSetGroupDto,
  SetupApiError,
} from '../permissions/types';
import { fieldErrorFor } from '../permissions/types';
import { DEFAULT_APP_HELP, DefaultAppSelect, useTenantApps } from './DefaultAppSelect';
import type { GroupDetailPane } from '../permissions/detailPane';
import { isAssignableUserRow } from '../permissions/objectCatalog';
import { formatAuditDate } from '../permissions/formatAuditDate';

export type { GroupDetailPane } from '../permissions/detailPane';
export {
  groupDetailPaneSearchParams,
  parseGroupDetailPane,
} from '../permissions/detailPane';

export type GroupNavContext = {
  pane: GroupDetailPane;
  goOverview: () => void;
};

const fieldClass =
  'w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-muted/70 transition-[border-color,box-shadow] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60';

const btnSecondary =
  'rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors';

const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as SetupApiError).message);
  }
  return fallback;
}

export interface PermissionSetGroupDetailProps {
  group: PermissionSetGroupDto;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onGroupUpdated: (group: PermissionSetGroupDto) => void;
  onClone: () => void;
  onDelete: () => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
  onNavContextChange?: (ctx: GroupNavContext) => void;
  /** Active deep-link pane (URL-synced by parent). */
  pane?: GroupDetailPane;
  /** Called whenever the active pane changes (for URL sync). */
  onPaneChange?: (pane: GroupDetailPane) => void;
}

/**
 * Grupo de conjuntos de permisos detail: metadata + component conjuntos de permisos + user assignments.
 */
export function PermissionSetGroupDetail(props: PermissionSetGroupDetailProps) {
  const { group } = props;
  // Remount when the group's metadata changes so the label/description
  // drafts start from the saved values.
  const resetKey = [group.key, group.label, group.description ?? '', group.mutingSetKey ?? '', group.defaultAppSlug ?? ''].join('|');
  return <PermissionSetGroupDetailInner key={resetKey} {...props} />;
}

function PermissionSetGroupDetailInner({
  group,
  pending,
  onPending,
  onGroupUpdated,
  onClone,
  onDelete,
  onError,
  onStatus,
  onNavContextChange,
  pane = { id: 'overview' },
  onPaneChange,
}: PermissionSetGroupDetailProps) {
  const setPane = useCallback(
    (next: GroupDetailPane) => {
      onPaneChange?.(next);
    },
    [onPaneChange],
  );

  const [label, setLabel] = useState(group.label);
  const [description, setDescription] = useState(group.description ?? '');
  const [editingMeta, setEditingMeta] = useState(false);
  const [defaultApp, setDefaultApp] = useState<string | null>(group.defaultAppSlug ?? null);
  const [defaultAppError, setDefaultAppError] = useState<string | null>(null);
  const tenantApps = useTenantApps();
  const savedApp = group.defaultAppSlug ?? null;
  const savedAppLabel =
    savedApp === null
      ? 'Ninguna'
      : (tenantApps.data?.find((a) => a.slug === savedApp)?.label ?? savedApp);

  const goOverview = useCallback(() => {
    setEditingMeta(false);
    setPane({ id: 'overview' });
  }, [setPane]);

  const paneId = pane.id;
  useEffect(() => {
    onNavContextChange?.({ pane, goOverview });
    // Only re-notify when the active pane identity changes — not when the
    // parent re-renders with a fresh onPaneChange closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pane tracked via paneId
  }, [paneId, goOverview, onNavContextChange]);

  const saveMetadata = () => {
    onError(null);
    onStatus(null);
    setDefaultAppError(null);
    onPending(async () => {
      try {
        const updated = await updatePermissionSetGroup(group.key, {
          label,
          description: description.trim() || null,
          // Absent = unchanged, null = clear (PUT is partial).
          ...(defaultApp !== savedApp ? { defaultAppSlug: defaultApp } : {}),
        });
        onGroupUpdated({
          ...group,
          ...updated,
          componentSets: Array.isArray(updated.componentSets)
            ? updated.componentSets
            : group.componentSets,
        });
        setEditingMeta(false);
        onStatus('Cambios guardados.');
      } catch (err) {
        const appError = fieldErrorFor(err, '/defaultAppSlug');
        if (appError) setDefaultAppError(appError);
        else onError(errorMessage(err, 'No se pudo guardar.'));
      }
    });
  };

  const cancelMetadata = () => {
    setLabel(group.label);
    setDescription(group.description ?? '');
    setDefaultApp(savedApp);
    setDefaultAppError(null);
    setEditingMeta(false);
  };

  if (pane.id === 'components') {
    return (
      <GroupComponents
        group={group}
        pending={pending}
        onPending={onPending}
        onGroupUpdated={onGroupUpdated}
        onBack={() => setPane({ id: 'overview' })}
        onError={onError}
        onStatus={onStatus}
      />
    );
  }

  if (pane.id === 'assignments') {
    return (
      <ManageGroupAssignments
        groupKey={group.key}
        pending={pending}
        onPending={onPending}
        onBack={() => setPane({ id: 'overview' })}
        onError={onError}
        onStatus={onStatus}
      />
    );
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editingMeta ? (
          <>
            <button
              type="button"
              onClick={cancelMetadata}
              disabled={pending}
              className={btnSecondary}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={saveMetadata}
              disabled={pending || !label.trim()}
              className={btnPrimary}
            >
              {pending ? 'Guardando…' : 'Guardar'}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setPane({ id: 'assignments' })}
              disabled={pending}
              className={btnPrimary}
            >
              Administrar asignaciones
            </button>
            <button
              type="button"
              onClick={() => setEditingMeta(true)}
              disabled={pending}
              className={btnSecondary}
            >
              Editar
            </button>
            <button
              type="button"
              onClick={onClone}
              disabled={pending}
              className={btnSecondary}
            >
              Clonar
            </button>
            <details className="relative">
              <summary
                className={`${btnSecondary} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
              >
                Más
              </summary>
              <div className="absolute right-0 z-10 mt-1 min-w-[10rem] rounded-lg border border-border-subtle bg-surface p-1 shadow-card">
                <button
                  type="button"
                  onClick={onDelete}
                  disabled={pending}
                  className="block w-full rounded-md px-3 py-2 text-left text-xs font-semibold text-status-danger hover:bg-status-danger/10 disabled:opacity-40"
                >
                  Eliminar
                </button>
              </div>
            </details>
          </>
        )}
      </div>

      <div className="rounded-xl border border-border-subtle bg-surface shadow-card">
        <div className="grid gap-5 p-6 sm:grid-cols-2">
          <MetaField label="Etiqueta">
            {editingMeta ? (
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                disabled={pending}
                className={fieldClass}
              />
            ) : (
              <p className="text-sm text-text-main">{group.label}</p>
            )}
          </MetaField>
          <MetaField label="Nombre de API">
            <p className="font-mono text-sm text-text-muted">{group.key}</p>
          </MetaField>
          <div className="sm:col-span-2">
            <MetaField label="Descripción">
              {editingMeta ? (
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={pending}
                  rows={3}
                  className={`${fieldClass} resize-y`}
                />
              ) : (
                <p className="text-sm text-text-main">
                  {group.description?.trim() ? group.description : '—'}
                </p>
              )}
            </MetaField>
          </div>
          <div className="sm:col-span-2">
            {editingMeta ? (
              <DefaultAppSelect
                id="psg-default-app"
                value={defaultApp}
                onChange={setDefaultApp}
                disabled={pending}
                error={defaultAppError}
              />
            ) : (
              <MetaField label="Aplicación inicial">
                <p className="text-sm text-text-main">{savedAppLabel}</p>
                <p className="mt-0.5 text-[12px] text-text-muted">{DEFAULT_APP_HELP}</p>
              </MetaField>
            )}
          </div>
          <MetaField label="Conjuntos de permisos">
            <p className="text-sm text-text-main">
              {group.componentSets.length} componente
              {group.componentSets.length === 1 ? '' : 's'}
            </p>
          </MetaField>
          <MetaField label="Creado">
            <p className="text-sm text-text-main">
              {group.createdBy?.trim() ? group.createdBy : '—'}
            </p>
            {group.createdAt ? (
              <p
                className="mt-0.5 text-[12px] text-text-muted"
                suppressHydrationWarning
              >
                {formatAuditDate(group.createdAt)}
              </p>
            ) : null}
          </MetaField>
          <MetaField label="Last Modified By">
            <p className="text-sm text-text-main">
              {group.lastModifiedBy?.trim() ? group.lastModifiedBy : '—'}
            </p>
            {group.updatedAt ? (
              <p
                className="mt-0.5 text-[12px] text-text-muted"
                suppressHydrationWarning
              >
                {formatAuditDate(group.updatedAt)}
              </p>
            ) : null}
          </MetaField>
        </div>
      </div>

      <nav aria-labelledby="psg-apps-heading" className="space-y-3">
        <div>
          <h2
            id="psg-apps-heading"
            className="font-display text-base font-semibold text-text-main"
          >
            Componentes
          </h2>
          <p className="mt-0.5 text-[12px] text-text-muted">
            Un grupo de conjuntos de permisos empaqueta conjuntos de permisos. Al asignarlo a
            un usuario, hereda la unión de esos sets.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setPane({ id: 'components' })}
          className="group flex w-full items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface px-5 py-3.5 text-left shadow-card transition-colors hover:border-primary/40 hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-primary group-hover:underline">
              Conjuntos de permisos
            </span>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-text-muted">
              Agregá o quitá conjuntos de permisos de este grupo.
            </span>
          </span>
          <span
            className="mt-0.5 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-surface-alt text-text-muted transition-colors group-hover:bg-primary group-hover:text-white"
            aria-hidden="true"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8.5 5l7 7-7 7V5z" />
            </svg>
          </span>
        </button>
      </nav>

      <GroupMuting
        group={group}
        pending={pending}
        onPending={onPending}
        onGroupUpdated={onGroupUpdated}
        onError={onError}
        onStatus={onStatus}
      />
    </section>
  );
}

function MetaField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
        {label}
      </p>
      {children}
    </div>
  );
}

const EMPTY_SETS: PermissionSetDto[] = [];
const EMPTY_GROUP_ASSIGNMENTS: PermissionSetGroupAssignmentDto[] = [];
const EMPTY_USERS: AssignableUserDto[] = [];

function GroupComponents({
  group,
  pending,
  onPending,
  onGroupUpdated,
  onBack,
  onError,
  onStatus,
}: {
  group: PermissionSetGroupDto;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onGroupUpdated: (group: PermissionSetGroupDto) => void;
  onBack: () => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
}) {
  const setsQuery = useQuery({
    queryKey: ['setup', 'permission-sets'],
    queryFn: listPermissionSets,
    retry: false,
  });
  const allSets: PermissionSetDto[] = setsQuery.data ?? EMPTY_SETS;
  const loading = setsQuery.isPending;
  const [find, setFind] = useState('');
  const [pickChoice, setPickChoice] = useState('');

  const inGroup = useMemo(
    () => new Set(group.componentSets.map((c) => c.key)),
    [group.componentSets],
  );

  const available = useMemo(
    () => allSets.filter((s) => !inGroup.has(s.key)),
    [allSets, inGroup],
  );

  const visibleComponents = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (!q) return group.componentSets;
    return group.componentSets.filter((c) =>
      `${c.label} ${c.key}`.toLowerCase().includes(q),
    );
  }, [group.componentSets, find]);

  const setsError = setsQuery.error;
  const reportSetsError = useEffectEvent((err: unknown) => {
    onError(errorMessage(err, 'No se pudieron cargar los conjuntos de permisos.'));
  });
  useEffect(() => {
    if (setsError) reportSetsError(setsError);
  }, [setsError]);

  // Selection is clamped in render: a stale pick falls back to the first
  // available set instead of being corrected by an effect.
  const pickKey = available.some((item) => item.key === pickChoice)
    ? pickChoice
    : (available[0]?.key ?? '');

  const addSet = () => {
    if (!pickKey) return;
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        const updated = await addPermissionSetToGroup(group.key, pickKey);
        onGroupUpdated(updated);
        onStatus('Conjunto de permisos agregado al grupo.');

      } catch (err) {
        onError(errorMessage(err, 'No se pudo agregar el conjunto de permisos.'));
      }
    });
  };

  const removeSet = (setKey: string, setLabel: string) => {
    if (
      !window.confirm(
        `¿Quitar “${setLabel}” de este grupo de conjuntos de permisos?`,
      )
    ) {
      return;
    }
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        const updated = await removePermissionSetFromGroup(group.key, setKey);
        onGroupUpdated(updated);
        onStatus('Conjunto de permisos quitado del grupo.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo quitar el conjunto de permisos.'));
      }
    });
  };

  return (
    <section className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className={btnSecondary}
        aria-label="Volver al overview del grupo de conjuntos de permisos"
        autoFocus
      >
        ← Grupo de conjuntos de permisos
      </button>
      <p className="text-sm text-text-muted">
        Componentes de “{group.label}”. La unión de sus permisos define lo que
        hereda un usuario con este grupo.
      </p>

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border-subtle bg-surface p-4 shadow-card">
        <div className="min-w-[14rem] flex-1">
          <label
            htmlFor="psg-add-set"
            className="mb-1 block text-xs font-semibold text-text-main"
          >
            Agregar conjunto de permisos
          </label>
          <select
            id="psg-add-set"
            value={pickKey}
            onChange={(e) => setPickChoice(e.target.value)}
            disabled={pending || loading || available.length === 0}
            className={fieldClass}
          >
            {available.length === 0 ? (
              <option value="">
                {loading ? 'Cargando…' : 'No hay sets disponibles'}
              </option>
            ) : (
              available.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label} ({s.key})
                </option>
              ))
            )}
          </select>
        </div>
        <button
          type="button"
          onClick={addSet}
          disabled={pending || !pickKey || available.length === 0}
          className={btnPrimary}
        >
          Agregar
        </button>
      </div>

      <input
        type="search"
        value={find}
        onChange={(e) => setFind(e.target.value)}
        disabled={pending}
        placeholder="Buscar componentes…"
        aria-label="Buscar componentes"
        className={`max-w-md ${fieldClass}`}
      />

      <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
        {group.componentSets.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-text-muted">
            Este grupo aún no tiene conjuntos de permisos. Agregá al menos uno
            antes de asignarlo a usuarios.
          </p>
        ) : visibleComponents.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-text-muted">
            Ningún componente coincide con la búsqueda.
          </p>
        ) : (
          <table className="w-full min-w-[28rem] text-left text-sm">
            <thead>
              <tr className="border-b border-border-subtle bg-surface-alt">
                <th className="px-4 py-3 font-semibold text-text-main">
                  Conjunto de permisos
                </th>
                <th className="px-4 py-3 font-semibold text-text-main">
                  Nombre de API
                </th>
                <th className="px-4 py-3 text-right font-semibold text-text-main">
                  Acción
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleComponents.map((c) => (
                <tr
                  key={c.id}
                  className="border-b border-border-subtle last:border-0"
                >
                  <td className="px-4 py-3 font-semibold text-text-main">
                    {c.label}
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-text-muted">
                    {c.key}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => removeSet(c.key, c.label)}
                      disabled={pending}
                      className="text-xs font-semibold text-status-danger hover:underline disabled:opacity-40"
                    >
                      Quitar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function ManageGroupAssignments({
  groupKey,
  pending,
  onPending,
  onBack,
  onError,
  onStatus,
}: {
  groupKey: string;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onBack: () => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
}) {
  const assignmentsQuery = useQuery({
    queryKey: ['setup', 'permission-set-group-assignments', groupKey],
    queryFn: async () => {
      const [assignments, users] = await Promise.all([
        listPermissionSetGroupAssignments(groupKey),
        listAssignableUsers(),
      ]);
      return { assignments, users };
    },
    retry: false,
  });
  const assignments: PermissionSetGroupAssignmentDto[] =
    assignmentsQuery.data?.assignments ?? EMPTY_GROUP_ASSIGNMENTS;
  const users: AssignableUserDto[] = assignmentsQuery.data?.users ?? EMPTY_USERS;
  const loading = assignmentsQuery.isPending;
  const [find, setFind] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'activo' | 'inactivo'>(
    'activo',
  );
  const [assignFilter, setAssignFilter] = useState<
    'all' | 'assigned' | 'unassigned'
  >('all');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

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
      const hay = `${u.displayName} ${u.email}`.toLowerCase();
      return hay.includes(q);
    });
  }, [users, find, statusFilter, assignFilter, assignmentByUser]);

  const selectableVisible = useMemo(
    () =>
      visibleUsers.filter((u) => {
        const assigned = assignmentByUser.has(u.id);
        return assigned || u.isActive;
      }),
    [visibleUsers, assignmentByUser],
  );

  const allVisibleSelected =
    selectableVisible.length > 0 &&
    selectableVisible.every((u) => selectedIds.has(u.id));

  const selectedAssignable = useMemo(() => {
    const out: AssignableUserDto[] = [];
    for (const u of users) {
      if (!selectedIds.has(u.id)) continue;
      if (assignmentByUser.has(u.id)) continue;
      if (!u.isActive) continue;
      out.push(u);
    }
    return out;
  }, [users, selectedIds, assignmentByUser]);

  const selectedRevocable = useMemo(() => {
    const out: AssignableUserDto[] = [];
    for (const u of users) {
      if (!selectedIds.has(u.id)) continue;
      if (!assignmentByUser.has(u.id)) continue;
      out.push(u);
    }
    return out;
  }, [users, selectedIds, assignmentByUser]);

  const reload = async () => {
    await assignmentsQuery.refetch({ throwOnError: true });
  };

  const loadError = assignmentsQuery.error;
  const reportLoadError = useEffectEvent((err: unknown) => {
    onError(errorMessage(err, 'No se pudieron cargar las asignaciones.'));
  });
  useEffect(() => {
    if (loadError) reportLoadError(loadError);
  }, [loadError]);

  const toggleSelected = (userId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev);
        for (const u of selectableVisible) next.delete(u.id);
        return next;
      }
      const next = new Set(prev);
      for (const u of selectableVisible) next.add(u.id);
      return next;
    });
  };

  const assign = (userId: string) => {
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        await grantPermissionSetGroupToUser(userId, groupKey);
        await reload();
        onStatus('Grupo asignado.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo asignar.'));
      }
    });
  };

  const revoke = (userId: string, userLabel: string) => {
    if (
      !window.confirm(
        `¿Quitar este grupo de conjuntos de permisos de “${userLabel}”?`,
      )
    ) {
      return;
    }
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        await revokePermissionSetGroupFromUser(userId, groupKey);
        await reload();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(userId);
          return next;
        });
        onStatus('Asignación eliminada.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo quitar la asignación.'));
      }
    });
  };

  const bulkAssign = () => {
    if (selectedAssignable.length === 0) return;
    const n = selectedAssignable.length;
    if (
      !window.confirm(
        `¿Asignar este grupo de conjuntos de permisos a ${n} usuario${n === 1 ? '' : 's'} activo${n === 1 ? '' : 's'}?`,
      )
    ) {
      return;
    }
    onError(null);
    onStatus(null);
    onPending(async () => {
      let ok = 0;
      const failures: string[] = [];
      for (const u of selectedAssignable) {
        try {
          await grantPermissionSetGroupToUser(u.id, groupKey);
          ok += 1;
        } catch {
          failures.push(u.displayName || u.email);
        }
      }
      await reload();
      setSelectedIds(new Set());
      if (failures.length === 0) {
        onStatus(
          ok === 1
            ? 'Grupo de conjuntos de permisos asignado a 1 usuario.'
            : `Grupo de conjuntos de permisos asignado a ${ok} usuarios.`,
        );
      } else {
        onError(
          `Asignados ${ok} de ${n}. Falló: ${failures.slice(0, 3).join(', ')}${
            failures.length > 3 ? '…' : ''
          }`,
        );
      }
    });
  };

  const bulkRevoke = () => {
    if (selectedRevocable.length === 0) return;
    const n = selectedRevocable.length;
    if (
      !window.confirm(
        `¿Quitar este grupo de conjuntos de permisos de ${n} usuario${n === 1 ? '' : 's'}?`,
      )
    ) {
      return;
    }
    onError(null);
    onStatus(null);
    onPending(async () => {
      let ok = 0;
      const failures: string[] = [];
      for (const u of selectedRevocable) {
        try {
          await revokePermissionSetGroupFromUser(u.id, groupKey);
          ok += 1;
        } catch {
          failures.push(u.displayName || u.email);
        }
      }
      await reload();
      setSelectedIds(new Set());
      if (failures.length === 0) {
        onStatus(
          ok === 1
            ? 'Asignación eliminada de 1 usuario.'
            : `Asignación eliminada de ${ok} usuarios.`,
        );
      } else {
        onError(
          `Quitados ${ok} de ${n}. Falló: ${failures.slice(0, 3).join(', ')}${
            failures.length > 3 ? '…' : ''
          }`,
        );
      }
    });
  };

  return (
    <section className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className={btnSecondary}
        aria-label="Volver al overview del grupo de conjuntos de permisos"
        autoFocus
      >
        ← Grupo de conjuntos de permisos
      </button>

      <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card">
        <div className="flex flex-col gap-3 border-b border-border-subtle bg-surface-workspace px-4 py-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1 sm:max-w-md">
            <label
              htmlFor="psg-assign-find"
              className="mb-1 block text-xs font-semibold text-text-main"
            >
              Buscar
            </label>
            <input
              id="psg-assign-find"
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              disabled={pending || loading}
              placeholder="Buscar en registros…"
              className={fieldClass}
            />
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label
                htmlFor="psg-assign-status"
                className="mb-1 block text-xs font-semibold text-text-main"
              >
                Estado
              </label>
              <select
                id="psg-assign-status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as typeof statusFilter)
                }
                disabled={pending || loading}
                className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              >
                <option value="all">Todos</option>
                <option value="activo">Activo</option>
                <option value="inactivo">Inactivo</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="psg-assign-state"
                className="mb-1 block text-xs font-semibold text-text-main"
              >
                Asignación
              </label>
              <select
                id="psg-assign-state"
                value={assignFilter}
                onChange={(e) =>
                  setAssignFilter(e.target.value as typeof assignFilter)
                }
                disabled={pending || loading}
                className="rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              >
                <option value="all">Todos</option>
                <option value="assigned">Asignados</option>
                <option value="unassigned">Sin asignar</option>
              </select>
            </div>
          </div>
        </div>

        {selectedIds.size > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-primary-soft/40 px-4 py-2.5">
            <p className="mr-auto text-xs font-semibold text-text-main">
              {selectedIds.size} seleccionado
              {selectedIds.size === 1 ? '' : 's'}
            </p>
            <button
              type="button"
              onClick={bulkAssign}
              disabled={pending || selectedAssignable.length === 0}
              className={btnPrimary}
            >
              Asignar seleccionados
              {selectedAssignable.length > 0
                ? ` (${selectedAssignable.length})`
                : ''}
            </button>
            <button
              type="button"
              onClick={bulkRevoke}
              disabled={pending || selectedRevocable.length === 0}
              className="rounded-lg border border-status-danger/40 px-3 py-1.5 text-xs font-semibold text-status-danger hover:bg-status-danger/10 disabled:opacity-40 transition-colors"
            >
              Quitar seleccionados
              {selectedRevocable.length > 0
                ? ` (${selectedRevocable.length})`
                : ''}
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              disabled={pending}
              className={btnSecondary}
            >
              Limpiar
            </button>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          {loading ? (
            <p className="px-4 py-8 text-center text-sm text-text-muted">
              Cargando usuarios…
            </p>
          ) : visibleUsers.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-text-muted">
              Ningún usuario coincide con la búsqueda o los filtros.
            </p>
          ) : (
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">
                Usuarios para asignar este grupo de conjuntos de permisos
              </caption>
              <thead>
                <tr className="border-b border-border-subtle bg-surface-alt">
                  <th scope="col" className="w-10 px-3 py-3">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={pending || selectableVisible.length === 0}
                      onChange={toggleSelectAllVisible}
                      aria-label="Seleccionar todos los visibles"
                      className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-primary/40"
                    />
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                    Nombre
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                    Correo
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                    Estado
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                    Asignado
                  </th>
                  <th
                    scope="col"
                    className="px-4 py-3 text-right font-semibold text-text-main"
                  >
                    Acción
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map((u) => {
                  const assignment = assignmentByUser.get(u.id);
                  const isAssigned = Boolean(assignment);
                  const canSelect = isAssigned || u.isActive;
                  return (
                    <tr
                      key={u.id}
                      className="border-b border-border-subtle last:border-0"
                    >
                      <td className="px-3 py-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(u.id)}
                          disabled={pending || !canSelect}
                          onChange={() => toggleSelected(u.id)}
                          aria-label={`Seleccionar ${u.displayName}`}
                          className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-primary/40 disabled:opacity-40"
                        />
                      </td>
                      <td className="px-4 py-3 font-semibold text-text-main">
                        {u.displayName}
                      </td>
                      <td
                        className="max-w-[16rem] truncate px-4 py-3 font-mono text-[12px] text-text-muted"
                        title={u.email}
                      >
                        {u.email}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          status={u.isActive ? 'success' : 'neutral'}
                        >
                          {u.isActive ? 'Activo' : 'Inactivo'}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        {isAssigned ? (
                          <span suppressHydrationWarning>
                            {formatAuditDate(assignment?.grantedAt)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isAssigned ? (
                          <button
                            type="button"
                            onClick={() => revoke(u.id, u.displayName)}
                            disabled={pending}
                            className="text-xs font-semibold text-status-danger hover:underline disabled:opacity-40"
                          >
                            Quitar
                          </button>
                        ) : u.isActive ? (
                          <button
                            type="button"
                            onClick={() => assign(u.id)}
                            disabled={pending}
                            className="text-xs font-semibold text-primary hover:underline disabled:opacity-40"
                          >
                            Asignar
                          </button>
                        ) : (
                          <span className="text-xs font-medium text-text-muted">
                            Usuario inactivo
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className="border-t border-border-subtle px-4 py-2 text-[11px] text-text-muted">
          {visibleUsers.length} de {users.length} usuarios
          {selectedIds.size > 0
            ? ` · ${selectedIds.size} seleccionado${selectedIds.size === 1 ? '' : 's'}`
            : ''}
        </div>
      </div>
    </section>
  );
}

type MutingMode = 'view' | 'edit' | 'create';

/**
 * The group's muting set (at most one per group, S25): shows what it mutes and lets an admin
 * create, edit or delete it. Only what the group's component sets grant can be muted (Rust
 * answers MUTED_KEY_NOT_IN_GROUP otherwise), so the picker lists exactly those grants.
 */
function GroupMuting({
  group,
  pending,
  onPending,
  onGroupUpdated,
  onError,
  onStatus,
}: {
  group: PermissionSetGroupDto;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onGroupUpdated: (group: PermissionSetGroupDto) => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const mutingKey = group.mutingSetKey ?? null;
  const mutingQuery = useQuery({
    queryKey: ['setup', 'muting-set', mutingKey],
    queryFn: () => getMutingSet(mutingKey as string),
    enabled: mutingKey !== null,
    retry: false,
  });
  const muting = mutingKey !== null ? mutingQuery.data : undefined;

  const [mode, setMode] = useState<MutingMode>('view');
  const setsQuery = useQuery({
    queryKey: ['setup', 'permission-sets'],
    queryFn: listPermissionSets,
    retry: false,
    enabled: mode !== 'view',
  });

  const [draftKey, setDraftKey] = useState(`${group.key}-muting`);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftMutes, setDraftMutes] = useState<ReadonlySet<string>>(() => new Set());

  const loadError = mutingQuery.error;
  const reportLoadError = useEffectEvent((err: unknown) => {
    onError(errorMessage(err, 'No se pudo cargar el silenciado.'));
  });
  useEffect(() => {
    if (loadError) reportLoadError(loadError);
  }, [loadError]);

  const candidates = useMemo(() => {
    const inGroup = new Set(group.componentSets.map((c) => c.key));
    const out = new Set<string>(draftMutes);
    for (const s of setsQuery.data ?? EMPTY_SETS) {
      if (!inGroup.has(s.key)) continue;
      for (const g of s.grants) out.add(g);
    }
    return [...out].sort();
  }, [group.componentSets, setsQuery.data, draftMutes]);

  const startCreate = () => {
    setDraftKey(`${group.key}-muting`);
    setDraftLabel(`Silenciado de ${group.label}`);
    setDraftDescription('');
    setDraftMutes(new Set());
    setMode('create');
  };

  const startEdit = () => {
    if (!muting) return;
    setDraftLabel(muting.label);
    setDraftDescription(muting.description ?? '');
    setDraftMutes(new Set(muting.mutes));
    setMode('edit');
  };

  const toggleMute = (perm: string) => {
    setDraftMutes((prev) => {
      const next = new Set(prev);
      if (next.has(perm)) next.delete(perm);
      else next.add(perm);
      return next;
    });
  };

  const save = () => {
    onError(null);
    onStatus(null);
    const mutes = [...draftMutes].sort();
    onPending(async () => {
      try {
        if (mode === 'create') {
          const created = await createMutingSet({
            key: draftKey.trim(),
            label: draftLabel.trim(),
            description: draftDescription.trim() || undefined,
            permissionSetGroupKey: group.key,
            mutes,
          });
          queryClient.setQueryData(['setup', 'muting-set', created.key], created);
          setMode('view');
          onGroupUpdated({ ...group, mutingSetKey: created.key });
        } else if (mutingKey) {
          const updated = await updateMutingSet(mutingKey, {
            label: draftLabel.trim(),
            description: draftDescription.trim() || null,
            mutes,
          });
          queryClient.setQueryData(['setup', 'muting-set', mutingKey], updated);
          setMode('view');
        } else {
          // Edit mode without a muting set to update: nothing was written, so never claim it was.
          onError(
            'No se pudo guardar el silenciado: el grupo ya no tiene un conjunto de silenciado. Recargá la página.',
          );
          return;
        }
        onStatus('Silenciado guardado.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo guardar el silenciado.'));
      }
    });
  };

  const remove = () => {
    if (!mutingKey) return;
    if (
      !window.confirm(
        `¿Eliminar el silenciado de “${group.label}”? Los usuarios del grupo recuperan los permisos silenciados.`,
      )
    ) {
      return;
    }
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        await deleteMutingSet(mutingKey);
        queryClient.removeQueries({ queryKey: ['setup', 'muting-set', mutingKey] });
        onGroupUpdated({ ...group, mutingSetKey: null });
        onStatus('Silenciado eliminado.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo eliminar el silenciado.'));
      }
    });
  };

  const editing = mode !== 'view';

  return (
    <section aria-labelledby="psg-muting-heading" className="space-y-3">
      <div>
        <h2
          id="psg-muting-heading"
          className="font-display text-base font-semibold text-text-main"
        >
          Silenciado
        </h2>
        <p className="mt-0.5 text-[12px] text-text-muted">
          Un conjunto de silenciado silencia permisos de los conjuntos de permisos de este grupo
          solo para sus miembros. Cada grupo tiene como máximo uno.
        </p>
      </div>

      <div className="space-y-4 rounded-xl border border-border-subtle bg-surface p-5 shadow-card">
        {editing ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {mode === 'create' ? (
                <div>
                  <label
                    htmlFor="psg-muting-key"
                    className="mb-1 block text-xs font-semibold text-text-main"
                  >
                    Nombre de API del silenciado
                  </label>
                  <input
                    id="psg-muting-key"
                    aria-label="Clave del silenciado"
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    disabled={pending}
                    className={`${fieldClass} font-mono`}
                  />
                </div>
              ) : null}
              <div>
                <label
                  htmlFor="psg-muting-label"
                  className="mb-1 block text-xs font-semibold text-text-main"
                >
                  Etiqueta del silenciado
                </label>
                <input
                  id="psg-muting-label"
                  value={draftLabel}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  disabled={pending}
                  className={fieldClass}
                />
              </div>
              <div className="sm:col-span-2">
                <label
                  htmlFor="psg-muting-description"
                  className="mb-1 block text-xs font-semibold text-text-main"
                >
                  Descripción del silenciado
                </label>
                <textarea
                  id="psg-muting-description"
                  value={draftDescription}
                  onChange={(e) => setDraftDescription(e.target.value)}
                  disabled={pending}
                  rows={2}
                  className={`${fieldClass} resize-y`}
                />
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-semibold text-text-main">
                Permisos silenciados
              </legend>
              {setsQuery.isPending ? (
                <p className="text-sm text-text-muted">Cargando permisos…</p>
              ) : candidates.length === 0 ? (
                <p className="text-sm text-text-muted">
                  Los conjuntos de permisos del grupo no otorgan permisos para silenciar.
                </p>
              ) : (
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  {candidates.map((perm) => (
                    <li key={perm}>
                      <label className="flex items-center gap-2 text-sm text-text-main">
                        <input
                          type="checkbox"
                          aria-label={`Silenciar ${perm}`}
                          checked={draftMutes.has(perm)}
                          disabled={pending}
                          onChange={() => toggleMute(perm)}
                          className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-primary/40"
                        />
                        <span className="font-mono text-[12px]">{perm}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setMode('view')}
                disabled={pending}
                className={btnSecondary}
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={save}
                disabled={
                  pending ||
                  !draftLabel.trim() ||
                  (mode === 'create' && !draftKey.trim())
                }
                className={btnPrimary}
              >
                Guardar silenciado
              </button>
            </div>
          </>
        ) : mutingKey === null ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-text-muted">
              Este grupo no tiene conjunto de silenciado.
            </p>
            <button
              type="button"
              onClick={startCreate}
              disabled={pending}
              className={btnPrimary}
            >
              Crear silenciado
            </button>
          </div>
        ) : !muting ? (
          <p className="text-sm text-text-muted">
            {mutingQuery.isError ? 'No se pudo cargar el silenciado.' : 'Cargando silenciado…'}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-text-main">{muting.label}</p>
                <p className="font-mono text-[12px] text-text-muted">{muting.key}</p>
                {muting.description?.trim() ? (
                  <p className="mt-1 text-sm text-text-main">{muting.description}</p>
                ) : null}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={startEdit}
                  disabled={pending}
                  className={btnSecondary}
                >
                  Editar silenciado
                </button>
                <button
                  type="button"
                  onClick={remove}
                  disabled={pending}
                  className="rounded-lg border border-status-danger/40 px-3 py-1.5 text-xs font-semibold text-status-danger hover:bg-status-danger/10 disabled:opacity-40 transition-colors"
                >
                  Eliminar silenciado
                </button>
              </div>
            </div>
            {muting.mutes.length === 0 ? (
              <p className="text-sm text-text-muted">No silencia ningún permiso.</p>
            ) : (
              <ul
                aria-label="Permisos silenciados"
                className="flex flex-wrap gap-1.5"
              >
                {muting.mutes.map((perm) => (
                  <li
                    key={perm}
                    className="rounded-md bg-surface-alt px-2 py-1 font-mono text-[12px] text-text-main"
                  >
                    {perm}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
