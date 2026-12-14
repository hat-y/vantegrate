'use client';

import React, { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { ObjectPermissionMatrix } from './ObjectPermissionMatrix';
import { FieldPermissionMatrix } from './FieldPermissionMatrix';
import {
  fetchObjectCatalog,
  fetchTabCatalog,
  grantPermissionSetToUser,
  listAssignableUsers,
  listPermissionSetAssignments,
  revokePermissionSetFromUser,
  updatePermissionSet,
} from '../permissions/client';
import {
  combineMatrices,
  grantsToFieldMatrix,
  grantsToMatrix,
  type ObjectMatrixRow,
  seedFieldMatrixFromObjectChange,
  seedUncheckedFieldsFromObject,
} from '../permissions/grantsMatrix';
import {
  FALLBACK_OBJECT_CATALOG,
  isAssignableUserRow,
  secondaryApiLine,
  type SetupObjectCatalog,
} from '../permissions/objectCatalog';
import { formatAuditDate } from '../permissions/formatAuditDate';
import {
  findOrphanTabs,
  findTabsForResource,
  grantsToTabMatrix,
  tabMatrixToGrants,
  type TabCatalogEntry,
  type TabSettingRow,
} from '../permissions/tabCatalog';
import {
  featureAccessLabel,
  featureMatrixToGrants,
  findFeatureForTabSlug,
  grantsToFeatureMatrix,
  type FeatureCapabilityRow,
} from '../permissions/featureCatalog';
import type {
  AssignableUserDto,
  PermissionSetAssignmentDto,
  PermissionSetDto,
  SetupApiError,
} from '../permissions/types';
import { holdsPlatformGrant } from '../permissions/platformGrants';
import {
  VantiosActionGrantsPane,
  useVantiosActions,
} from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import { TabPermissionMatrix } from './TabPermissionMatrix';
import { FeaturePermissionMatrix } from './FeaturePermissionMatrix';
import {
  detailPaneSearchParams,
  parseDetailPane,
  type DetailPane,
} from '../permissions/detailPane';

export type { DetailPane } from '../permissions/detailPane';
export { detailPaneSearchParams, parseDetailPane } from '../permissions/detailPane';

export type DetailNavContext = {
  pane: DetailPane;
  objectLabel?: string;
  tabLabel?: string;
  goOverview: () => void;
  goObjectSettings: () => void;
};

export function objectAccessLabel(row: ObjectMatrixRow): string {
  const parts: string[] = [];
  if (row.canRead) parts.push('Leer');
  if (row.canCreate) parts.push('Crear');
  if (row.canEdit) parts.push('Editar');
  if (row.canDelete) parts.push('Eliminar');
  if (row.canViewAll) parts.push('Ver todo');
  if (row.canModifyAll) parts.push('Modificar todo');
  return parts.length > 0 ? parts.join(', ') : 'Sin acceso';
}

const fieldClass =
  'w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-muted/70 transition-[border-color,box-shadow] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60';

const btnSecondary =
  'rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors';

const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';

export interface PermissionSetDetailProps {
  set: PermissionSetDto;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onSetUpdated: (set: PermissionSetDto) => void;
  onClone: () => void;
  onDelete: () => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
  onNavContextChange?: (ctx: DetailNavContext) => void;
  /** Active deep-link pane (URL-synced by parent). */
  pane?: DetailPane;
  /** Called whenever the active pane changes (for URL sync). */
  onPaneChange?: (pane: DetailPane) => void;
}

/**
 * Salesforce-shaped conjunto de permisos detail (Vantegrate chrome):
 * Overview → Configuración de objetos → object Edit; Administrar asignaciones → Users.
 */
export function PermissionSetDetail(props: PermissionSetDetailProps) {
  const { set } = props;
  // Remount when the set changes (save, reload, other set) so every draft
  // (label, matrices, editing flags) starts from the new set.
  const resetKey = [
    set.key,
    set.updatedAt ?? '',
    set.label,
    set.description ?? '',
    set.grants.join(','),
  ].join('|');
  return <PermissionSetDetailInner key={resetKey} {...props} />;
}

function PermissionSetDetailInner({
  set,
  pending,
  onPending,
  onSetUpdated,
  onClone,
  onDelete,
  onError,
  onStatus,
  onNavContextChange,
  pane = { id: 'overview' },
  onPaneChange,
}: PermissionSetDetailProps) {
  const setPane = useCallback(
    (next: DetailPane) => {
      onPaneChange?.(next);
    },
    [onPaneChange],
  );

  const objectCatalogQuery = useQuery({
    queryKey: ['setup', 'object-catalog'],
    queryFn: fetchObjectCatalog,
    retry: false,
  });
  const catalog = useMemo<SetupObjectCatalog>(
    () =>
      objectCatalogQuery.data ?? {
        objects: [...FALLBACK_OBJECT_CATALOG],
        fields: [],
      },
    [objectCatalogQuery.data],
  );
  const catalogReady = !objectCatalogQuery.isPending;

  const tabCatalogQuery = useQuery({
    queryKey: ['setup', 'tab-catalog'],
    queryFn: fetchTabCatalog,
    retry: false,
  });
  const tabCatalog = useMemo<TabCatalogEntry[]>(
    () => tabCatalogQuery.data?.tabs ?? [],
    [tabCatalogQuery.data],
  );
  const tabCatalogReady = !tabCatalogQuery.isPending;

  // Matrices: derived from the set + catalogs until the user edits; an edit
  // (or a saved result) is held as an override and dropped by the key reset.
  const baseTabMatrix = useMemo(
    () => grantsToTabMatrix(set.grants, tabCatalog),
    [set.grants, tabCatalog],
  );
  const [tabMatrixEdit, setTabMatrixEdit] = useState<TabSettingRow[] | null>(null);
  const tabMatrix = tabMatrixEdit ?? baseTabMatrix;
  const setTabMatrix = (
    u: TabSettingRow[] | ((prev: TabSettingRow[]) => TabSettingRow[]),
  ) =>
    setTabMatrixEdit((prev) => {
      const cur = prev ?? baseTabMatrix;
      return typeof u === 'function' ? u(cur) : u;
    });

  // The VantiOS group is listed only where the organization has the licence and the caller can
  // read its catalogue (the endpoint answers 403/licence errors otherwise).
  const vantiosActions = useVantiosActions();

  const [featureMatrix, setFeatureMatrix] = useState<FeatureCapabilityRow[]>(
    () => grantsToFeatureMatrix(set.grants),
  );
  const [editingTabs, setEditingTabs] = useState(false);
  const [label, setLabel] = useState(set.label);
  const [description, setDescription] = useState(set.description ?? '');
  const [editingMeta, setEditingMeta] = useState(false);

  const baseMatrix = useMemo(
    () => grantsToMatrix(set.grants, catalog.objects),
    [set.grants, catalog.objects],
  );
  const [matrixEdit, setMatrixEdit] = useState<typeof baseMatrix | null>(null);
  const matrix = matrixEdit ?? baseMatrix;
  const setMatrix = (
    u: typeof baseMatrix | ((prev: typeof baseMatrix) => typeof baseMatrix),
  ) =>
    setMatrixEdit((prev) => {
      const cur = prev ?? baseMatrix;
      return typeof u === 'function' ? u(cur) : u;
    });

  const baseFieldMatrix = useMemo(
    () => grantsToFieldMatrix(set.grants, catalog.fields),
    [set.grants, catalog.fields],
  );
  const [fieldMatrixEdit, setFieldMatrixEdit] = useState<
    typeof baseFieldMatrix | null
  >(null);
  const fieldMatrix = fieldMatrixEdit ?? baseFieldMatrix;
  const setFieldMatrix = (
    u:
      | typeof baseFieldMatrix
      | ((prev: typeof baseFieldMatrix) => typeof baseFieldMatrix),
  ) =>
    setFieldMatrixEdit((prev) => {
      const cur = prev ?? baseFieldMatrix;
      return typeof u === 'function' ? u(cur) : u;
    });
  const [editingObject, setEditingObject] = useState(false);

  const objectLabelForPane = useMemo(() => {
    if (pane.id !== 'object') return undefined;
    return (
      catalog.objects.find((o) => o.resource === pane.resource)?.label ??
      pane.resource
    );
  }, [pane, catalog.objects]);

  const tabLabelForPane = useMemo(() => {
    if (pane.id !== 'tab') return undefined;
    return (
      tabMatrix.find((r) => r.tabId === pane.tabId)?.tabLabel ?? pane.tabId
    );
  }, [pane, tabMatrix]);

  const goOverview = useCallback(() => {
    setEditingObject(false);
    setEditingTabs(false);
    setEditingMeta(false);
    setPane({ id: 'overview' });
  }, [setPane]);

  const goObjectSettings = useCallback(() => {
    setEditingObject(false);
    setEditingTabs(false);
    setPane({ id: 'object-settings' });
  }, [setPane]);

  const paneKey =
    pane.id === 'object'
      ? `object:${pane.resource}`
      : pane.id === 'tab'
        ? `tab:${pane.tabId}`
        : pane.id;

  useEffect(() => {
    onNavContextChange?.({
      pane,
      objectLabel: objectLabelForPane,
      tabLabel: tabLabelForPane,
      goOverview,
      goObjectSettings,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pane tracked via paneKey
  }, [
    paneKey,
    objectLabelForPane,
    tabLabelForPane,
    goOverview,
    goObjectSettings,
    onNavContextChange,
  ]);

  const openObject = (resource: string) => {
    setEditingObject(false);
    setEditingTabs(false);
    setTabMatrix(grantsToTabMatrix(set.grants, tabCatalog));
    setPane({ id: 'object', resource });
  };

  const openConsoleTab = (tabId: string) => {
    setEditingObject(false);
    setEditingTabs(false);
    setTabMatrix(grantsToTabMatrix(set.grants, tabCatalog));
    setFeatureMatrix(grantsToFeatureMatrix(set.grants));
    setPane({ id: 'tab', tabId });
  };

  const saveMetadata = () => {
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        const updated = await updatePermissionSet(set.key, {
          label,
          description: description.trim() || null,
        });
        onSetUpdated({
          ...set,
          ...updated,
          grants: Array.isArray(updated.grants) ? updated.grants : set.grants,
          label: updated.label ?? label,
          description:
            updated.description === undefined
              ? description.trim() || null
              : updated.description,
        });
        setEditingMeta(false);
        onStatus('Cambios guardados.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo guardar.'));
      }
    });
  };

  const cancelMetadata = () => {
    setLabel(set.label);
    setDescription(set.description ?? '');
    setEditingMeta(false);
  };

  const saveObjectPermissions = (resource: string) => {
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        const seededFields = seedUncheckedFieldsFromObject(fieldMatrix, matrix);
        const objectGrants = combineMatrices(
          matrix,
          seededFields,
          set.grants,
          catalog.objects,
        );
        // Persist Configuración de pestañas for this object (and any other tab rows in state).
        const grants = tabMatrixToGrants(tabMatrix, objectGrants);
        const updated = await updatePermissionSet(set.key, { grants });
        const normalized: PermissionSetDto = {
          ...set,
          ...updated,
          grants: Array.isArray(updated.grants) ? updated.grants : grants,
        };
        onSetUpdated(normalized);
        setMatrix(grantsToMatrix(normalized.grants, catalog.objects));
        setFieldMatrix(grantsToFieldMatrix(normalized.grants, catalog.fields));
        setTabMatrix(grantsToTabMatrix(normalized.grants, tabCatalog));
        setEditingObject(false);
        onStatus('Configuración de objetos guardada.');
      } catch (err) {
        onError(
          errorMessage(err, 'No se pudo guardar la configuración de objetos.'),
        );
      }
    });
  };

  const cancelObjectEdit = () => {
    setMatrix(grantsToMatrix(set.grants, catalog.objects));
    setFieldMatrix(grantsToFieldMatrix(set.grants, catalog.fields));
    setTabMatrix(grantsToTabMatrix(set.grants, tabCatalog));
    setEditingObject(false);
  };

  const saveTabSettings = () => {
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        const withFeatures = featureMatrixToGrants(featureMatrix, set.grants);
        const grants = tabMatrixToGrants(tabMatrix, withFeatures);
        const updated = await updatePermissionSet(set.key, { grants });
        const normalized: PermissionSetDto = {
          ...set,
          ...updated,
          grants: Array.isArray(updated.grants) ? updated.grants : grants,
        };
        onSetUpdated(normalized);
        setTabMatrix(grantsToTabMatrix(normalized.grants, tabCatalog));
        setFeatureMatrix(grantsToFeatureMatrix(normalized.grants));
        setEditingTabs(false);
        onStatus('Configuración del tab guardada.');
      } catch (err) {
        onError(
          errorMessage(err, 'No se pudo guardar la configuración del tab.'),
        );
      }
    });
  };

  const cancelTabEdit = () => {
    setTabMatrix(grantsToTabMatrix(set.grants, tabCatalog));
    setFeatureMatrix(grantsToFeatureMatrix(set.grants));
    setEditingTabs(false);
  };

  if (pane.id === 'object-settings') {
    return (
      <ObjectSettingsList
        matrix={matrix}
        pending={pending}
        catalogReady={catalogReady}
        catalogObjects={catalog.objects}
        tabCatalog={tabCatalog}
        tabRows={tabMatrix}
        tabCatalogReady={tabCatalogReady}
        featureRows={featureMatrix}
        onBack={() => setPane({ id: 'overview' })}
        onOpenObject={openObject}
        onOpenTab={openConsoleTab}
      />
    );
  }

  if (pane.id === 'tab') {
    const tabRow = tabMatrix.filter((r) => r.tabId === pane.tabId);
    const heading = tabLabelForPane ?? pane.tabId;
    const tabSlug = tabRow[0]?.tabSlug;
    const featureDef = tabSlug ? findFeatureForTabSlug(tabSlug) : undefined;
    const featureRow = featureDef
      ? featureMatrix.find((r) => r.resource === featureDef.resource)
      : undefined;

    return (
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              cancelTabEdit();
              setPane({ id: 'object-settings' });
            }}
            className={btnSecondary}
          >
            ← Configuración de objetos
          </button>
          <div className="flex flex-wrap gap-2">
            {editingTabs ? (
              <>
                <button
                  type="button"
                  onClick={cancelTabEdit}
                  disabled={pending}
                  className={btnSecondary}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={saveTabSettings}
                  disabled={pending}
                  className={btnPrimary}
                >
                  {pending ? 'Guardando…' : 'Guardar'}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setEditingTabs(true)}
                disabled={pending}
                className={btnPrimary}
              >
                Editar
              </button>
            )}
          </div>
        </div>

        <header>
          <h2 className="font-display text-lg font-semibold text-text-main">
            {heading}
          </h2>
          <p className="mt-1 text-sm text-text-muted">
            Configuración de pestañas y permisos de funcionalidad para esta herramienta de la consola.
          </p>
        </header>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-text-main">Configuración de pestañas</h3>
          <p className="text-[12px] text-text-muted">
            Disponible muestra la pestaña en el lanzador de apps. Visible la abre por
            defecto. Visible implica Disponible.
          </p>
          {tabRow.length > 0 ? (
            <TabPermissionMatrix
              rows={tabRow}
              onChange={(next) => {
                const byId = new Map(next.map((r) => [r.tabId, r]));
                setTabMatrix((prev) =>
                  prev.map((r) => byId.get(r.tabId) ?? r),
                );
              }}
              disabled={pending || !editingTabs}
            />
          ) : (
            <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-4 text-xs text-text-muted">
              No se encontró este tab en el catálogo.
            </p>
          )}
        </div>

        {featureDef && featureRow ? (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-text-main">
              Permisos de feature
            </h3>
            <p className="text-[12px] text-text-muted">
              Qué puede hacer este conjunto de permisos dentro de {featureDef.label}.
            </p>
            <FeaturePermissionMatrix
              def={featureDef}
              row={featureRow}
              onChange={(next) => {
                setFeatureMatrix((prev) =>
                  prev.map((r) =>
                    r.resource === next.resource ? next : r,
                  ),
                );
              }}
              disabled={pending || !editingTabs}
            />
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-4 text-xs text-text-muted">
            Este tab todavía no tiene permisos de funcionalidad en el catálogo.
          </p>
        )}
      </section>
    );
  }

  if (pane.id === 'object') {
    const objectRow = matrix.filter((r) => r.resource === pane.resource);
    const objectFields = fieldMatrix.filter((r) => r.resource === pane.resource);
    const objectLabel = objectLabelForPane ?? pane.resource;
    const linkedTabEntries = findTabsForResource(
      tabCatalog,
      pane.resource,
      catalog.objects.find((o) => o.resource === pane.resource)?.apiName,
    );
    const linkedTabRows = tabMatrix.filter((row) =>
      linkedTabEntries.some((t) => t.tabId === row.tabId),
    );

    return (
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              cancelObjectEdit();
              setPane({ id: 'object-settings' });
            }}
            className={btnSecondary}
          >
            ← Configuración de objetos
          </button>
          <div className="flex flex-wrap gap-2">
            {editingObject ? (
              <>
                <button
                  type="button"
                  onClick={cancelObjectEdit}
                  disabled={pending}
                  className={btnSecondary}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => saveObjectPermissions(pane.resource)}
                  disabled={pending}
                  className={btnPrimary}
                >
                  {pending ? 'Guardando…' : 'Guardar'}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setEditingObject(true)}
                disabled={pending}
                className={btnPrimary}
              >
                Editar
              </button>
            )}
          </div>
        </div>

        <header>
          <h2 className="font-display text-lg font-semibold text-text-main">
            {objectLabel}
          </h2>
          <p className="mt-1 text-sm text-text-muted">
            {objectRow.length === 0
              ? `El recurso «${pane.resource}» no está en el catálogo.`
              : 'Permisos de objeto, campo y Configuración de pestañas (Disponible / Visible) para este recurso.'}
          </p>
        </header>

        {objectRow.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-6 text-center text-sm text-text-muted">
            Este objeto no está en el catálogo de Configuración de objetos. Volvé a la
            lista e elegí un objeto o tab válido.
          </p>
        ) : null}

        {objectRow.length > 0 && linkedTabRows.length > 0 ? (
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-text-main">
              Configuración de pestañas
            </h3>
            <p className="text-[12px] text-text-muted">
              Disponible muestra la pestaña en el lanzador de apps. Visible la abre por
              defecto. Visible implica Disponible.
            </p>
            <TabPermissionMatrix
              rows={linkedTabRows}
              onChange={(next) => {
                const byId = new Map(next.map((r) => [r.tabId, r]));
                setTabMatrix((prev) =>
                  prev.map((r) => byId.get(r.tabId) ?? r),
                );
              }}
              disabled={pending || !editingObject}
            />
          </div>
        ) : objectRow.length > 0 && tabCatalogReady ? (
          <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-4 text-xs text-text-muted">
            Este objeto no tiene un tab asociado en el console.
          </p>
        ) : null}

        {objectRow.length > 0 ? (
          <>
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-text-main">
                Permisos de objeto
              </h3>
              <ObjectPermissionMatrix
                rows={objectRow}
                onChange={(next) => {
                  const prevRow = matrix.find((row) => row.resource === pane.resource);
                  const nextRow = next.find((row) => row.resource === pane.resource);
                  setMatrix((prev) =>
                    prev.map(
                      (row) =>
                        next.find((n) => n.resource === row.resource) ?? row,
                    ),
                  );
                  if (prevRow && nextRow) {
                    setFieldMatrix((prev) =>
                      seedFieldMatrixFromObjectChange(
                        prev,
                        pane.resource,
                        prevRow,
                        nextRow,
                      ),
                    );
                  }
                }}
                disabled={pending || !editingObject}
              />
            </div>

            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-text-main">
                Permisos de campo
              </h3>
              {objectFields.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-6 text-center text-xs text-text-muted">
                  Este objeto no tiene campos activos en el catálogo.
                </p>
              ) : (
                <FieldPermissionMatrix
                  rows={objectFields}
                  onChange={(next) => {
                    setFieldMatrix((prev) => {
                      const others = prev.filter(
                        (r) => r.resource !== pane.resource,
                      );
                      return [...others, ...next];
                    });
                  }}
                  disabled={pending || !editingObject}
                />
              )}
            </div>
          </>
        ) : null}
      </section>
    );
  }

  if (pane.id === 'vantios') {
    return (
      <VantiosActionGrantsPane
        set={set}
        pending={pending}
        onPending={onPending}
        onSetUpdated={onSetUpdated}
        onError={onError}
        onStatus={onStatus}
        onBack={goOverview}
      />
    );
  }

  if (pane.id === 'assignments') {
    return (
      <ManageAssignments
        setKey={set.key}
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
              <p className="text-sm text-text-main">{set.label}</p>
            )}
          </MetaField>
          <MetaField label="Nombre de API">
            <p className="font-mono text-sm text-text-muted">{set.key}</p>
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
                  {set.description?.trim() ? set.description : '—'}
                </p>
              )}
            </MetaField>
          </div>
          <MetaField label="Creado">
            <p className="text-sm text-text-main">
              {set.createdBy?.trim() ? set.createdBy : '—'}
            </p>
            {set.createdAt ? (
              <p
                className="mt-0.5 text-[12px] text-text-muted"
                suppressHydrationWarning
              >
                {formatAuditDate(set.createdAt)}
              </p>
            ) : null}
          </MetaField>
          <MetaField label="Last Modified By">
            <p className="text-sm text-text-main">
              {set.lastModifiedBy?.trim() ? set.lastModifiedBy : '—'}
            </p>
            {set.updatedAt ? (
              <p
                className="mt-0.5 text-[12px] text-text-muted"
                suppressHydrationWarning
              >
                {formatAuditDate(set.updatedAt)}
              </p>
            ) : null}
          </MetaField>
        </div>
      </div>

      {holdsPlatformGrant(set.grants) ? (
        <p
          role="note"
          className="rounded-lg border border-border-subtle bg-surface-alt px-3 py-2 text-[12px] text-text-muted"
        >
          Este conjunto lo gestiona Vantegrate. Podés cambiar el resto de sus permisos, pero no se puede asignar,
          cambiar su vencimiento, borrar ni agregar a un grupo desde acá.
        </p>
      ) : null}

      <nav aria-labelledby="ps-apps-heading" className="space-y-3">
        <div>
          <h2
            id="ps-apps-heading"
            className="font-display text-base font-semibold text-text-main"
          >
            Aplicaciones
          </h2>
          <p className="mt-0.5 text-[12px] text-text-muted">
            Objetos y pestañas de la consola: permisos y Configuración de pestañas (Disponible / Visible).
          </p>
        </div>
        <ul className="space-y-2">
          <li>
            <RelatedLink
              title="Configuración de objetos"
              description="Objetos (permisos + tabs) y pestañas de la consola como Procesar."
              onClick={() => setPane({ id: 'object-settings' })}
            />
          </li>
          {vantiosActions.isSuccess ? (
            <li>
              <RelatedLink
                title="VantiOS"
                description="Acciones que VantiOS puede proponer a las personas de este conjunto (aprobar documentos, confirmar pedidos, cerrar conversaciones…)."
                onClick={() => setPane({ id: 'vantios' })}
              />
            </li>
          ) : null}
        </ul>
      </nav>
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

function RelatedLink({
  title,
  description,
  onClick,
}: {
  title: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface px-5 py-3.5 text-left shadow-card transition-colors hover:border-primary/40 hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
    >
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-primary group-hover:underline">
          {title}
        </span>
        <span className="mt-0.5 block text-[12px] leading-relaxed text-text-muted">
          {description}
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
  );
}

function tabAccessLabel(row: TabSettingRow): string {
  if (row.visible) return 'Visible';
  if (row.available) return 'Disponible';
  return 'Sin acceso';
}

function ObjectSettingsList({
  matrix,
  pending,
  catalogReady,
  catalogObjects,
  tabCatalog,
  tabRows,
  tabCatalogReady,
  featureRows,
  onBack,
  onOpenObject,
  onOpenTab,
}: {
  matrix: ObjectMatrixRow[];
  pending: boolean;
  catalogReady: boolean;
  catalogObjects: SetupObjectCatalog['objects'];
  tabCatalog: TabCatalogEntry[];
  tabRows: TabSettingRow[];
  tabCatalogReady: boolean;
  featureRows: FeatureCapabilityRow[];
  onBack: () => void;
  onOpenObject: (resource: string) => void;
  onOpenTab: (tabId: string) => void;
}) {
  const [find, setFind] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'object' | 'tab'>('all');
  const query = find.trim().toLowerCase();

  const orphanEntries = useMemo(
    () => findOrphanTabs(tabCatalog, catalogObjects),
    [tabCatalog, catalogObjects],
  );
  const orphanTabIds = useMemo(
    () => new Set(orphanEntries.map((t) => t.tabId)),
    [orphanEntries],
  );

  type ListRow =
    | {
        kind: 'object';
        key: string;
        label: string;
        detail: string;
        access: string;
        resource: string;
      }
    | {
        kind: 'tab';
        key: string;
        label: string;
        detail: string;
        access: string;
        tabId: string;
      };

  const rows = useMemo((): ListRow[] => {
    const objectRows: ListRow[] = matrix.map((row) => ({
      kind: 'object',
      key: `object:${row.resource}`,
      label: row.label,
      detail: secondaryApiLine(row.label, row.resource) ?? '',
      access: objectAccessLabel(row),
      resource: row.resource,
    }));
    const tabOnly: ListRow[] = tabRows
      .filter((row) => orphanTabIds.has(row.tabId))
      .map((row) => {
        const feature = findFeatureForTabSlug(row.tabSlug);
        const featureRow = feature
          ? featureRows.find((f) => f.resource === feature.resource)
          : undefined;
        const tabPart = tabAccessLabel(row);
        const featurePart = featureRow
          ? featureAccessLabel(featureRow)
          : null;
        const access =
          featurePart && featurePart !== 'Sin acceso'
            ? `${tabPart} · ${featurePart}`
            : tabPart;
        const slugHint = secondaryApiLine(row.tabLabel, row.tabSlug);
        const detail = slugHint
          ? `${row.appLabel} · ${slugHint}`
          : row.appLabel;
        return {
          kind: 'tab' as const,
          key: `tab:${row.tabId}`,
          label: row.tabLabel,
          detail,
          access,
          tabId: row.tabId,
        };
      });
    return [...objectRows, ...tabOnly].sort((a, b) =>
      a.label.localeCompare(b.label, 'es'),
    );
  }, [matrix, tabRows, orphanTabIds, featureRows]);

  const visibleRows = useMemo(() => {
    const byKind =
      kindFilter === 'all'
        ? rows
        : rows.filter((row) => row.kind === kindFilter);
    if (!query) return byKind;
    return byKind.filter((row) => {
      const resource =
        row.kind === 'object' ? ` ${row.resource}` : '';
      return `${row.label} ${row.detail}${resource} ${row.access}`
        .toLowerCase()
        .includes(query);
    });
  }, [rows, kindFilter, query]);

  const emptyCopy = (() => {
    if (rows.length === 0) {
      return 'El catálogo todavía no tiene objetos ni pestañas de la consola.';
    }
    if (query) {
      return 'Ningún objeto o tab coincide con la búsqueda.';
    }
    if (kindFilter === 'object') {
      return 'No hay objetos en el catálogo para este filtro.';
    }
    if (kindFilter === 'tab') {
      return 'No hay pestañas de la consola sin objeto asociado.';
    }
    return 'No hay elementos para mostrar.';
  })();

  const loading = !catalogReady || !tabCatalogReady;

  const kindChip = (id: 'all' | 'object' | 'tab', label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setKindFilter(id)}
      disabled={pending || loading}
      className={[
        'rounded-sm px-2.5 py-1 text-[12px] font-semibold transition-colors',
        kindFilter === id
          ? 'bg-primary text-white'
          : 'bg-surface-alt text-text-muted hover:text-text-main',
      ].join(' ')}
    >
      {label}
    </button>
  );

  return (
    <section className="space-y-5">
      <button type="button" onClick={onBack} className={btnSecondary}>
        ← Conjunto de permisos
      </button>

      <div className="space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-text-main">
            Configuración de objetos
          </h2>
          <p className="mt-0.5 text-sm text-text-muted">
            Separá objetos de datos y pestañas de la consola. El Tipo indica cuál
            estás abriendo.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {kindChip('all', 'Todos')}
          {kindChip('object', 'Objetos')}
          {kindChip('tab', 'Tabs')}
        </div>
        <input
          type="text"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          disabled={pending}
          placeholder="Buscar objetos o tabs…"
          aria-label="Buscar objetos o tabs"
          className={`max-w-md ${fieldClass}`}
        />
        <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
          {loading ? (
            <p className="px-4 py-8 text-center text-sm text-text-muted">
              Cargando catálogo…
            </p>
          ) : visibleRows.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-text-muted">
              {emptyCopy}
            </p>
          ) : (
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border-subtle bg-surface-alt">
                  <th className="px-4 py-3 font-semibold text-text-main">
                    Nombre
                  </th>
                  <th className="px-4 py-3 font-semibold text-text-main">
                    Tipo
                  </th>
                  <th className="px-4 py-3 font-semibold text-text-main">
                    Acceso
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr
                    key={row.key}
                    className="border-b border-border-subtle last:border-0"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() =>
                          row.kind === 'object'
                            ? onOpenObject(row.resource)
                            : onOpenTab(row.tabId)
                        }
                        className="font-semibold text-primary hover:underline"
                      >
                        {row.label}
                      </button>
                      {row.detail ? (
                        <p
                          className={
                            row.kind === 'object'
                              ? 'font-mono text-[11px] text-text-muted'
                              : 'text-[11px] text-text-muted'
                          }
                        >
                          {row.detail}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-text-muted">
                      {row.kind === 'object' ? 'Objeto' : 'Pestaña'}
                    </td>
                    <td className="px-4 py-3 text-text-main">{row.access}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}

const EMPTY_ASSIGNMENTS: PermissionSetAssignmentDto[] = [];
const EMPTY_USERS: AssignableUserDto[] = [];

function ManageAssignments({
  setKey,
  pending,
  onPending,
  onBack,
  onError,
  onStatus,
}: {
  setKey: string;
  pending: boolean;
  onPending: (fn: () => Promise<void>) => void;
  onBack: () => void;
  onError: (message: string | null) => void;
  onStatus: (message: string | null) => void;
}) {
  const assignmentsQuery = useQuery({
    queryKey: ['setup', 'permission-set-assignments', setKey],
    queryFn: async () => {
      const [assignments, users] = await Promise.all([
        listPermissionSetAssignments(setKey),
        listAssignableUsers(),
      ]);
      return { assignments, users };
    },
    retry: false,
  });
  const assignments: PermissionSetAssignmentDto[] =
    assignmentsQuery.data?.assignments ?? EMPTY_ASSIGNMENTS;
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
    const map = new Map<string, PermissionSetAssignmentDto>();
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
        await grantPermissionSetToUser(userId, setKey);
        await reload();
        onStatus('Conjunto de permisos asignado.');
      } catch (err) {
        onError(errorMessage(err, 'No se pudo asignar.'));
      }
    });
  };

  const revoke = (userId: string, userLabel: string) => {
    if (!window.confirm(`¿Quitar este conjunto de permisos de “${userLabel}”?`)) return;
    onError(null);
    onStatus(null);
    onPending(async () => {
      try {
        await revokePermissionSetFromUser(userId, setKey);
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
        `¿Asignar este conjunto de permisos a ${n} usuario${n === 1 ? '' : 's'} activo${n === 1 ? '' : 's'}?`,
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
          await grantPermissionSetToUser(u.id, setKey);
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
            ? 'Conjunto de permisos asignado a 1 usuario.'
            : `Conjunto de permisos asignado a ${ok} usuarios.`,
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
        `¿Quitar este conjunto de permisos de ${n} usuario${n === 1 ? '' : 's'}?`,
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
          await revokePermissionSetFromUser(u.id, setKey);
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
      <button type="button" onClick={onBack} className={btnSecondary} autoFocus>
        ← Conjunto de permisos
      </button>

      <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card">
        <div className="flex flex-col gap-3 border-b border-border-subtle bg-surface-workspace px-4 py-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1 sm:max-w-md">
            <label
              htmlFor="ps-assign-find"
              className="mb-1 block text-xs font-semibold text-text-main"
            >
              Buscar
            </label>
            <input
              id="ps-assign-find"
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
                htmlFor="ps-assign-status"
                className="mb-1 block text-xs font-semibold text-text-main"
              >
                Estado
              </label>
              <select
                id="ps-assign-status"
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
                htmlFor="ps-assign-state"
                className="mb-1 block text-xs font-semibold text-text-main"
              >
                Asignación
              </label>
              <select
                id="ps-assign-state"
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
                Usuarios del sistema para asignar este conjunto de permisos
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
                        className="max-w-[10rem] truncate px-4 py-3 font-mono text-[12px] text-text-muted"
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

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as SetupApiError).message);
  }
  return fallback;
}
