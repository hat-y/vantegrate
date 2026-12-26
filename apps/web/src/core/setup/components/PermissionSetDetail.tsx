'use client';

import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { OBJECT_CATALOG_KEY, TAB_CATALOG_KEY, accessChanged } from '../queryKeys';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { actionsAbsent, actionsFailed, useVantiosActions } from '@/core/modules/vantios/setup/actionGrants';
import { fetchObjectCatalog, fetchTabCatalog, updatePermissionSet } from '../permissions/client';
import { tabOfPane, type DetailPane, type EditorTab } from '../permissions/detailPane';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../permissions/objectCatalog';
import type { PermissionSetDto, SetupApiError } from '../permissions/types';
import type { TabCatalogEntry } from '../permissions/tabCatalog';
import { ManagedBadge, ManagedNotice } from './permission-sets/ManagedBadge';
import { PermissionsTab } from './permission-set-detail/PermissionsTab';
import { SummaryTab } from './permission-set-detail/SummaryTab';
import { appOfPane, buildApps } from './permission-set-detail/catalogue';
import { setFigures } from './permission-set-detail/summaryFigures';
import { buildAbilities } from './abilities/model';
import { SetPeople } from './people/SetPeople';
import { MetaWindow } from './MetaWindow';
import { dirtyTabsOf, norm, withSeededFields } from './permission-set-detail/model';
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
type ViewTab = 'resumen' | 'permisos' | 'personas';
const TAB_LABEL: Record<ViewTab, string> = { resumen: 'Resumen', permisos: 'Permisos', personas: 'Personas' };
const TAB_ORDER: ViewTab[] = ['resumen', 'permisos', 'personas'];
/** The model still splits the grants in data and apps: both are edited in «Permisos». */
const viewOf = (tab: EditorTab): ViewTab => (tab === 'datos' || tab === 'apps' ? 'permisos' : tab);
const paneOfView = (tab: ViewTab): DetailPane =>
  tab === 'permisos' ? { id: 'apps' } : tab === 'personas' ? { id: 'assignments' } : { id: 'overview' };
const EMPTY_TABS: TabCatalogEntry[] = [];

export interface PermissionSetDetailProps {
  set: PermissionSetDto;
  onSetUpdated: (set: PermissionSetDto) => void;
  onClone: () => void;
  onDelete: () => void;
  /** Deep link: the tab (and object) the page opens on. */
  pane?: DetailPane;
  /** Called when the tab or the app changes, to keep the URL in sync; `push` adds a history entry. */
  onPaneChange?: (pane: DetailPane, push?: boolean) => void;
}

/**
 * A permission set: header, three tabs and ONE save bar. Every tab edits the same draft of the
 * grants; «Guardar cambios» sends them in a single PUT. The name and description are edited in their
 * own window, which saves on its own. The draft lives only while this set is open.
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
  const queryClient = useQueryClient();
  // The place on screen: it follows the URL (reload, back) without touching the draft.
  const [place, setPlace] = useState(pane);
  const paneKey = JSON.stringify(pane);
  const [seenPane, setSeenPane] = useState(paneKey);
  if (seenPane !== paneKey) {
    setSeenPane(paneKey);
    setPlace(pane);
  }
  const tab = viewOf(tabOfPane(place));
  const [draft, setDraft] = useState<string[] | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [saving, setSaving] = useState(false);

  const objectCatalogQuery = useQuery({
    queryKey: OBJECT_CATALOG_KEY,
    queryFn: fetchObjectCatalog,
    retry: false,
  });
  const tabCatalogQuery = useQuery({
    queryKey: TAB_CATALOG_KEY,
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
  const dirtyTabs = useMemo<ViewTab[]>(() => {
    const dirty = new Set<ViewTab>();
    if (draft) for (const t of dirtyTabsOf(base, draft, catalog)) dirty.add(viewOf(t));
    return TAB_ORDER.filter((t) => dirty.has(t));
  }, [draft, base, catalog]);
  const dirty = dirtyTabs.length > 0;
  const guard = useUnsavedChangesGuard(dirty);

  const apps = useMemo(() => buildApps({ catalog, tabs, vantios: vantiosActions }), [catalog, tabs, vantiosActions]);
  const openApp = appOfPane(place, apps);
  const vantiosAbsent = actionsAbsent(vantios);
  const loadingCatalogs = objectCatalogQuery.isPending || tabCatalogQuery.isPending || vantios.isPending;
  const abilities = useMemo(
    () => buildAbilities({ grants, catalog, tabs, actions: vantiosActions ?? [], vantiosAbsent }),
    [grants, catalog, tabs, vantiosActions, vantiosAbsent],
  );
  const figures = useMemo(() => setFigures(abilities, apps, grants), [abilities, apps, grants]);

  const go = useCallback(
    (next: DetailPane, push = false) => {
      setPlace(next);
      onPaneChange?.(next, push);
    },
    [onPaneChange],
  );

  const discard = () => setDraft(null);

  // The name has its own window and request: the grants not saved yet stay as they are.
  const saveName = async (label: string, description: string | null) => {
    const updated = await updatePermissionSet(set.key, { label, description });
    const next: PermissionSetDto = {
      ...set,
      ...updated,
      grants: Array.isArray(updated.grants) ? updated.grants : set.grants,
    };
    onSetUpdated(next);
    accessChanged(queryClient);
    toast({ title: `Guardaste los cambios de «${next.label}».`, type: 'success' });
  };

  const saveRef = useRef<() => void>(() => {});
  // In-flight guard read through a ref: «Reintentar» can fire before the render that clears
  // `saving` refreshes `saveRef`, and the stale closure would otherwise drop the retry.
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current || !dirty) return;
    const dataChanged = dirtyTabsOf(base, draft!, catalog).includes('datos');
    const body = { grants: dataChanged ? withSeededFields(draft!, catalog) : norm(draft!) };
    savingRef.current = true;
    setSaving(true);
    try {
      const updated = await updatePermissionSet(set.key, body);
      const next: PermissionSetDto = {
        ...set,
        ...updated,
        grants: Array.isArray(updated.grants) ? updated.grants : body.grants,
      };
      setDraft(null);
      onSetUpdated(next);
      accessChanged(queryClient);
      toast({ title: `Guardaste los cambios de «${next.label}».`, type: 'success' });
    } catch (err) {
      // Trying again cannot fix this one.
      const refused = (err as SetupApiError).code === 'PLATFORM_PERMISSION';
      toast({
        title: refused ? userMessage(err, 'No se pudo guardar.') : 'No se pudo guardar. Reintentá.',
        description: 'Tus cambios siguen acá: no se perdió nada.',
        type: 'error',
        action: refused ? undefined : { label: 'Reintentar', onClick: () => saveRef.current() },
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useLayoutEffect(() => {
    saveRef.current = () => void save();
  });

  const tabSpecs = TAB_ORDER.map((id) => ({
    id,
    label: TAB_LABEL[id],
    dirty: dirtyTabs.includes(id),
  }));
  const managed = set.managedByRepo === true;
  // Grants of a managed set belong to the system: they are read-only.
  const changeGrants = managed ? () => {} : setDraft;

  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Conjuntos de permisos', href: LIST_HREF },
          { label: set.label },
        ]}
        title={set.label}
        badge={
          <>
            {managed ? <ManagedBadge /> : null}
            <button type="button" className={setupBtn} disabled={saving} onClick={() => setEditingName(true)}>
              <Pencil className="size-4" aria-hidden="true" />
              {managed ? 'Ver datos' : 'Editar'}
            </button>
          </>
        }
        description={plainDescription(set.description) ?? 'Sin descripción.'}
      />
      <SetupTabs
        label="Secciones del conjunto"
        prefix="ps"
        tabs={tabSpecs}
        value={tab}
        onChange={(next) => go(paneOfView(next))}
      />

      {managed ? <ManagedNotice /> : null}
      <div role="tabpanel" id={setupPanelId('ps', tab)} aria-labelledby={setupTabId('ps', tab)}>
        {tab === 'resumen' ? (
          <SummaryTab
            set={set}
            abilities={loadingCatalogs ? null : abilities}
            figures={loadingCatalogs ? null : figures}
            onRetryAbilities={catalogsFailed ? retryCatalogs : undefined}
            onEditPermissions={() => go({ id: 'apps' })}
            onClone={onClone}
            onDelete={onDelete}
          />
        ) : null}
        {tab === 'permisos' ? (
          <PermissionsTab
            apps={apps}
            open={openApp}
            resource={place.id === 'object' ? place.resource : undefined}
            tabs={tabs}
            catalog={catalog}
            grants={grants}
            baseGrants={base}
            locked={managed}
            loading={loadingCatalogs}
            onRetry={catalogsFailed ? retryCatalogs : undefined}
            onOpen={(app, replace) => go(app ? { id: 'apps', app } : { id: 'apps' }, !replace)}
            onChange={changeGrants}
          />
        ) : null}
        {tab === 'personas' ? <SetPeople setKey={set.key} setLabel={set.label} /> : null}
      </div>

      <SaveBar dirty={dirty} saving={saving} dirtyTabs={dirtyTabs.map((t) => TAB_LABEL[t])} onDiscard={discard} onSave={() => void save()} />

      {editingName ? (
        <MetaWindow
          internalName={set.key}
          modifiedBy={set.lastModifiedBy ?? undefined}
          updatedAt={set.updatedAt}
          label={set.label}
          description={set.description ?? ''}
          about="Cómo se muestra este conjunto de permisos."
          readOnly={managed}
          onSave={saveName}
          onClose={() => setEditingName(false)}
        />
      ) : null}

      <Modal
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        size="sm"
        title="Tenés cambios sin guardar"
        description={`Cambios sin guardar en «${set.label}».`}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={setupBtn} onClick={guard.stay}>
              Seguir editando
            </button>
            <button type="button" className={`${setupBtn} !border-status-danger !text-status-danger`} onClick={guard.leave}>
              Salir sin guardar
            </button>
          </div>
        }
      >
        <p className="py-1 text-sm text-text-main">
          Tenés cambios sin guardar en «{set.label}». Si salís ahora, se pierden.
        </p>
      </Modal>
    </div>
  );
}
