'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { actionsFailed, useVantiosActions } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import { fetchObjectCatalog, fetchTabCatalog, updatePermissionSet } from '../permissions/client';
import {
  paneOfTab,
  tabOfPane,
  type DetailPane,
  type EditorTab,
} from '../permissions/detailPane';
import { formatAuditDate } from '../permissions/formatAuditDate';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../permissions/objectCatalog';
import type { PermissionSetDto } from '../permissions/types';
import type { TabCatalogEntry } from '../permissions/tabCatalog';
import { ManagedBadge, ManagedNotice, MANAGED_LABEL } from './permission-sets/ManagedBadge';
import { AppsTab, VANTIOS_APP } from './permission-set-detail/AppsTab';
import { DataTab } from './permission-set-detail/DataTab';
import { buildAbilities } from './abilities/model';
import { PeopleAssignments } from './people/PeopleAssignments';
import { SummaryTab } from './permission-set-detail/SummaryTab';
import {
  dirtyTabsOf,
  norm,
  sameGrants,
  withSeededFields,
} from './permission-set-detail/model';
import {
  SaveBar,
  SetupPageHeader,
  SetupTabs,
  setupBtn,
  setupPanelId,
  setupTabId,
  plainDescription,
  useUnsavedChangesGuard,
} from './ui';

export type { DetailPane } from '../permissions/detailPane';
export { detailPaneSearchParams, parseDetailPane } from '../permissions/detailPane';

const LIST_HREF = '/setup/administracion/permission-sets';
const TAB_LABEL: Record<EditorTab, string> = {
  resumen: 'Resumen',
  datos: 'Datos',
  apps: 'Apps y acciones',
  personas: 'Personas',
};
const TAB_ORDER: EditorTab[] = ['resumen', 'datos', 'apps', 'personas'];
const EMPTY_TABS: TabCatalogEntry[] = [];

export interface PermissionSetDetailProps {
  set: PermissionSetDto;
  onSetUpdated: (set: PermissionSetDto) => void;
  onClone: () => void;
  onDelete: () => void;
  /** Deep link: the tab (and object) the page opens on. */
  pane?: DetailPane;
  /** Called when the tab or the object changes, to keep the URL in sync. */
  onPaneChange?: (pane: DetailPane) => void;
}

/**
 * A permission set: header, four tabs and ONE save bar. Every tab edits the same draft of the
 * grants (plus the name and description); «Guardar cambios» sends them in a single PUT. The draft
 * lives only while this set is open: another set, or leaving the page, starts clean.
 */
export function PermissionSetDetail(props: PermissionSetDetailProps) {
  return <PermissionSetDetailInner key={props.set.key} {...props} />;
}

function PermissionSetDetailInner({
  set,
  onSetUpdated,
  onClone,
  onDelete,
  pane = { id: 'overview' },
  onPaneChange,
}: PermissionSetDetailProps) {
  const { toast } = useToast();
  const [tab, setTab] = useState<EditorTab>(() => tabOfPane(pane));
  const [resource, setResource] = useState<string | undefined>(() =>
    pane.id === 'object' ? pane.resource : undefined,
  );
  const [app, setApp] = useState<string | undefined>(() => (pane.id === 'vantios' ? VANTIOS_APP : undefined));
  const [draft, setDraft] = useState<string[] | null>(null);
  const [metaDraft, setMetaDraft] = useState<{ label: string; description: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const objectCatalogQuery = useQuery({
    queryKey: ['setup', 'object-catalog'],
    queryFn: fetchObjectCatalog,
    retry: false,
  });
  const tabCatalogQuery = useQuery({
    queryKey: ['setup', 'tab-catalog'],
    queryFn: fetchTabCatalog,
    retry: false,
  });
  // The VantiOS group is listed only where the organization has the licence and the caller can
  // read its catalogue (the endpoint answers 403 otherwise).
  const vantios = useVantiosActions();

  const catalog = useMemo<SetupObjectCatalog>(
    () => objectCatalogQuery.data ?? { objects: [...FALLBACK_OBJECT_CATALOG], fields: [] },
    [objectCatalogQuery.data],
  );
  const tabs = tabCatalogQuery.data?.tabs ?? EMPTY_TABS;
  const vantiosActions = vantios.isSuccess ? vantios.data : undefined;
  const catalogsFailed = objectCatalogQuery.isError || tabCatalogQuery.isError || actionsFailed(vantios);
  const retryCatalogs = () => {
    void objectCatalogQuery.refetch();
    void tabCatalogQuery.refetch();
    void vantios.refetch();
  };

  const base = useMemo(() => norm(set.grants), [set.grants]);
  const grants = draft ?? base;
  const label = metaDraft?.label ?? set.label;
  const description = metaDraft?.description ?? set.description ?? '';

  const metaDirty =
    metaDraft !== null &&
    (metaDraft.label.trim() !== set.label.trim() ||
      metaDraft.description.trim() !== (set.description ?? '').trim());
  const grantsDirty = draft !== null && !sameGrants(draft, base);
  const dirtyTabs = useMemo<EditorTab[]>(() => {
    const dirty = new Set<EditorTab>();
    if (metaDirty) dirty.add('resumen');
    if (draft) for (const t of dirtyTabsOf(base, draft, catalog)) dirty.add(t);
    return TAB_ORDER.filter((t) => dirty.has(t));
  }, [metaDirty, draft, base, catalog]);
  const dirty = dirtyTabs.length > 0;
  const guard = useUnsavedChangesGuard(dirty);

  const abilities = useMemo(
    () => buildAbilities({ grants, catalog, tabs, actions: vantiosActions ?? [] }),
    [grants, catalog, tabs, vantiosActions],
  );

  const changeTab = useCallback(
    (next: EditorTab) => {
      setTab(next);
      onPaneChange?.(paneOfTab(next, resource));
    },
    [onPaneChange, resource],
  );

  const selectResource = useCallback(
    (next: string) => {
      setResource(next);
      onPaneChange?.(paneOfTab('datos', next));
    },
    [onPaneChange],
  );

  const discard = () => {
    setDraft(null);
    setMetaDraft(null);
  };

  const saveRef = useRef<() => void>(() => {});
  // In-flight guard read through a ref: «Reintentar» can fire before the render that clears
  // `saving` refreshes `saveRef`, and the stale closure would otherwise drop the retry.
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current || !dirty) return;
    if (!label.trim()) {
      setTab('resumen');
      return;
    }
    const body: { label?: string; description?: string | null; grants?: string[] } = {};
    if (metaDirty) {
      body.label = label.trim();
      body.description = description.trim() || null;
    }
    if (grantsDirty && draft) {
      const dataChanged = dirtyTabsOf(base, draft, catalog).includes('datos');
      body.grants = dataChanged ? withSeededFields(draft, catalog) : norm(draft);
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const updated = await updatePermissionSet(set.key, body);
      const next: PermissionSetDto = {
        ...set,
        ...updated,
        grants: Array.isArray(updated.grants) ? updated.grants : (body.grants ?? set.grants),
      };
      setDraft(null);
      setMetaDraft(null);
      onSetUpdated(next);
      toast({ title: `Guardaste los cambios de «${next.label || label.trim()}».`, type: 'success' });
    } catch {
      toast({
        title: 'No se pudo guardar. Reintentá.',
        description: 'Tus cambios siguen acá: no se perdió nada.',
        type: 'error',
        action: { label: 'Reintentar', onClick: () => saveRef.current() },
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    saveRef.current = () => void save();
  });

  const tabSpecs = TAB_ORDER.map((id) => ({
    id,
    label: TAB_LABEL[id],
    dirty: dirtyTabs.includes(id),
  }));
  const modifiedBy = set.lastModifiedBy?.trim();
  const managed = set.managedByRepo === true;
  // Grants of a managed set belong to the repository: the editing tabs are read-only.
  const lockGrants = managed && (tab === 'datos' || tab === 'apps');
  const changeGrants = managed ? () => {} : setDraft;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Conjuntos de permisos', href: LIST_HREF },
          { label: set.label },
        ]}
        title={set.label}
        description={plainDescription(set.description) ?? 'Sin descripción.'}
        actions={
          <>
            {managed ? <ManagedBadge /> : null}
            <button type="button" className={setupBtn} onClick={onClone}>
              <Copy className="size-4" aria-hidden="true" />
              Clonar
            </button>
            <button
              type="button"
              className={`${setupBtn} text-status-danger`}
              onClick={onDelete}
              disabled={managed}
              title={managed ? MANAGED_LABEL : undefined}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Eliminar
            </button>
          </>
        }
      />
      <SetupTabs
        label="Secciones del conjunto"
        prefix="ps"
        tabs={tabSpecs}
        value={tab}
        onChange={changeTab}
      />

      {managed ? <ManagedNotice /> : null}
      <div role="tabpanel" id={setupPanelId('ps', tab)} aria-labelledby={setupTabId('ps', tab)}>
        {tab === 'resumen' ? (
          <SummaryTab
            set={set}
            abilities={abilities}
            onRetryAbilities={catalogsFailed ? retryCatalogs : undefined}
            label={label}
            description={description}
            onLabelChange={(next) => setMetaDraft({ label: next, description })}
            onDescriptionChange={(next) => setMetaDraft({ label, description: next })}
          />
        ) : null}
        {tab === 'datos' ? (
          <DataTab
            grants={grants}
            baseGrants={base}
            catalog={objectCatalogQuery.data}
            loading={objectCatalogQuery.isPending}
            failed={objectCatalogQuery.isError}
            onRetry={() => void objectCatalogQuery.refetch()}
            initialResource={resource}
            onSelectResource={selectResource}
            locked={lockGrants}
            onChange={changeGrants}
          />
        ) : null}
        {tab === 'apps' ? (
          <AppsTab
            grants={grants}
            baseGrants={base}
            tabs={tabCatalogQuery.data?.tabs}
            loading={tabCatalogQuery.isPending}
            failed={tabCatalogQuery.isError}
            onRetry={() => void tabCatalogQuery.refetch()}
            vantiosActions={vantiosActions}
            app={app ?? (pane.id === 'tab' ? tabs.find((t) => t.tabId === pane.tabId)?.appName : undefined)}
            onSelectApp={setApp}
            locked={lockGrants}
            onChange={changeGrants}
          />
        ) : null}
        {tab === 'personas' ? <PeopleAssignments kind="set" itemKey={set.key} itemLabel={set.label} /> : null}
      </div>

      <SaveBar dirty={dirty} saving={saving} dirtyTabs={dirtyTabs.map((t) => TAB_LABEL[t])} onDiscard={discard} onSave={() => void save()} />

      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="Tenés cambios sin guardar"
        description={`Cambios sin guardar en «${set.label}».`}
        message={`Tenés cambios sin guardar en «${set.label}». Si salís ahora, se pierden.`}
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
        destructive
      />
    </div>
  );
}
