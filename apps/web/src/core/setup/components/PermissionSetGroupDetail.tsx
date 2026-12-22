'use client';

import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  OBJECT_CATALOG_KEY,
  TAB_CATALOG_KEY,
  accessChanged,
  mutingSetKeyOf,
  permissionSetsQuery,
} from '../queryKeys';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { actionsAbsent, actionsFailed, useVantiosActions } from '@/core/modules/vantios/setup/actionGrants';
import {
  addPermissionSetToGroup,
  createMutingSet,
  deleteMutingSet,
  fetchObjectCatalog,
  fetchTabCatalog,
  getMutingSet,
  removePermissionSetFromGroup,
  updateMutingSet,
  updatePermissionSetGroup,
} from '../permissions/client';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../permissions/objectCatalog';
import type { TabCatalogEntry } from '../permissions/tabCatalog';
import { isEntered } from '../permissions/entrances';
import { fieldErrorFor } from '../permissions/types';
import type { MutingSetDto, PermissionSetGroupDto } from '../permissions/types';
import { grantPhrase, takesNothing, type CatalogContext } from './permission-set-groups/grantPhrase';
import { sameGrants } from './permission-set-detail/model';
import { effectiveResult, unionOf } from './permission-set-groups/effective';
import { ExceptionsSection } from './permission-set-groups/ExceptionsSection';
import { SetPeople } from './people/SetPeople';
import { MetaWindow } from './MetaWindow';
import { IncludedSetsSection } from './permission-set-groups/IncludedSetsSection';
import { GroupSummaryTab } from './permission-set-groups/GroupSummaryTab';
import { buildApps } from './permission-set-detail/catalogue';
import { setFigures } from './permission-set-detail/summaryFigures';
import {
  SaveBar,
  SetupPageHeader,
  SetupTabs,
  plainDescription,
  setupBtn,
  setupPanelId,
  setupTabId,
  useUnsavedChangesGuard,
} from './ui';
import type { GroupDetailPane } from '../permissions/detailPane';

export type { GroupDetailPane } from '../permissions/detailPane';
export { groupDetailPaneSearchParams, parseGroupDetailPane } from '../permissions/detailPane';

const LIST_HREF = '/setup/administracion/permission-set-groups';
type GroupTab = 'resumen' | 'conjuntos' | 'personas';
const TABS: ReadonlyArray<{ id: GroupTab; label: string; pane: GroupDetailPane['id'] }> = [
  { id: 'resumen', label: 'Resumen', pane: 'overview' },
  { id: 'conjuntos', label: 'Conjuntos', pane: 'components' },
  { id: 'personas', label: 'Personas', pane: 'assignments' },
];

const EMPTY_TABS: TabCatalogEntry[] = [];
const MUTING_KEY_MAX = 63;

/** `<group>-muting`, then `-muting-2`…: always a valid set key (1-63, the group key shortened if needed). */
function mutingSetKeyFor(groupKey: string, attempt: number): string {
  const suffix = attempt === 0 ? '-muting' : `-muting-${attempt + 1}`;
  return `${groupKey.slice(0, MUTING_KEY_MAX - suffix.length).replace(/[-_]+$/, '')}${suffix}`;
}

export interface PermissionSetGroupDetailProps {
  group: PermissionSetGroupDto;
  onGroupUpdated: (group: PermissionSetGroupDto) => void;
  onClone: () => void;
  onDelete: () => void;
  /** Deep link: the tab the page opens on. */
  pane?: GroupDetailPane;
  /** Called when the tab changes, to keep the URL in sync. */
  onPaneChange?: (pane: GroupDetailPane) => void;
}

/**
 * A group of permission sets, with the shape of a set: header, tabs and ONE save bar. The included
 * sets, the exceptions and the starting app are one draft; «Guardar cambios» sends the requests the
 * endpoints need (components, the exception set, the group). The name and description are edited in
 * their own window. The draft lives only while this group is open. «Personas» acts at once, like in a set.
 */
export function PermissionSetGroupDetail(props: PermissionSetGroupDetailProps) {
  return <PermissionSetGroupDetailInner key={props.group.key} {...props} />;
}

function PermissionSetGroupDetailInner({ group, onGroupUpdated, onClone, onDelete, pane, onPaneChange }: PermissionSetGroupDetailProps) {
  const [tab, setTab] = useState<GroupTab>(() => TABS.find((t) => t.pane === pane?.id)?.id ?? 'resumen');
  const openTab = (next: GroupTab) => {
    setTab(next);
    onPaneChange?.({ id: TABS.find((t) => t.id === next)!.pane });
  };
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // What is saved. A save that succeeds step by step moves it forward, so a retry only repeats what
  // is still missing; a new `group` from the page replaces it.
  const [saved, setSaved] = useState(group);
  const [seenGroup, setSeenGroup] = useState(group);
  if (seenGroup !== group) {
    setSeenGroup(group);
    setSaved(group);
  }

  const [setsDraft, setSetsDraft] = useState<string[] | null>(null);
  const [mutesDraft, setMutesDraft] = useState<string[] | null>(null);
  const [appDraft, setAppDraft] = useState<string | null | undefined>(undefined);
  const [editingName, setEditingName] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const mutingKey = saved.mutingSetKey ?? null;
  const mutingQuery = useQuery({
    queryKey: mutingSetKeyOf(mutingKey),
    queryFn: () => getMutingSet(mutingKey as string),
    enabled: mutingKey !== null,
    retry: false,
  });
  const setsQuery = useQuery(permissionSetsQuery);
  const objectCatalogQuery = useQuery({ queryKey: OBJECT_CATALOG_KEY, queryFn: fetchObjectCatalog, retry: false });
  const tabCatalogQuery = useQuery({ queryKey: TAB_CATALOG_KEY, queryFn: fetchTabCatalog, retry: false });
  const vantios = useVantiosActions();

  const catalog = useMemo<SetupObjectCatalog>(
    () => objectCatalogQuery.data ?? { objects: [...FALLBACK_OBJECT_CATALOG], fields: [] },
    [objectCatalogQuery.data],
  );
  const tabs = tabCatalogQuery.data?.tabs ?? EMPTY_TABS;
  const vantiosActions = vantios.isSuccess ? vantios.data : undefined;
  const vantiosAbsent = actionsAbsent(vantios);
  const ctx = useMemo<CatalogContext>(
    () => ({ catalog, tabs, actions: vantiosActions ?? [], vantiosAbsent }),
    [catalog, tabs, vantiosActions, vantiosAbsent],
  );

  const allSets = setsQuery.data ?? null;
  const setsReady = setsQuery.isSuccess;
  const mutingReady = mutingKey === null || mutingQuery.isSuccess;
  const muting = mutingKey !== null ? mutingQuery.data : undefined;

  const baseKeys = useMemo(() => saved.componentSets.map((c) => c.key), [saved.componentSets]);
  const includedKeys = setsDraft ?? baseKeys;
  const setsDirty = !sameGrants(includedKeys, baseKeys);
  const baseMutes = useMemo(() => muting?.mutes ?? [], [muting]);

  const union = useMemo(
    () =>
      unionOf(
        includedKeys
          .map((k) => allSets?.find((s) => s.key === k)?.grants)
          .filter((g): g is string[] => Array.isArray(g)),
      ),
    [includedKeys, allSets],
  );
  // `wanted` is what the user asked for and is never pruned, so adding a set back restores its
  // exceptions. What is shown and saved leaves out the exceptions of what no set gives any more.
  const wanted = mutesDraft ?? baseMutes;
  const mutes = useMemo(
    () => (setsReady && (setsDirty || mutesDraft !== null) ? wanted.filter((m) => union.includes(m)) : wanted),
    [setsReady, setsDirty, mutesDraft, wanted, union],
  );
  const mutesDirty = mutingReady && !sameGrants(mutes, baseMutes);

  const savedApp = saved.defaultAppSlug ?? null;
  const app = appDraft === undefined ? savedApp : appDraft;
  const appDirty = appDraft !== undefined && appDraft !== savedApp;

  const dirtyNames = [
    setsDirty ? 'Conjuntos incluidos' : null,
    mutesDirty ? 'Excepciones' : null,
    appDirty ? 'Al entrar se abre' : null,
  ].filter((n): n is string => n !== null);
  const dirty = dirtyNames.length > 0;
  const dirtyTab: Record<GroupTab, boolean> = {
    resumen: appDirty,
    conjuntos: setsDirty || mutesDirty,
    personas: false,
  };
  const guard = useUnsavedChangesGuard(dirty);

  const exceptionLabel = muting?.label ?? `Excepción de ${saved.label}`;
  const result = useMemo(
    () =>
      setsReady
        ? effectiveResult({
            grantLists: includedKeys
              .map((k) => allSets?.find((s) => s.key === k)?.grants)
              .filter((g): g is string[] => Array.isArray(g)),
            mutes,
            exceptionLabel,
            ctx,
          })
        : null,
    [setsReady, includedKeys, allSets, mutes, exceptionLabel, ctx],
  );
  const phraseOf = (key: string) => grantPhrase(key, ctx);
  const allowedBy = (key: string) =>
    includedKeys.flatMap((k) => allSets?.find((s) => s.key === k && s.grants.includes(key))?.label ?? []);
  const candidates = union.filter((g) => !mutes.includes(g) && !takesNothing(g, ctx));
  const loadingSummary =
    !mutingReady || objectCatalogQuery.isPending || tabCatalogQuery.isPending || vantios.isPending;
  const summary = loadingSummary ? null : result;
  const figures = useMemo(
    () =>
      summary
        ? setFigures(
            summary.abilities,
            buildApps({ catalog, tabs, vantios: vantiosActions }),
            summary.union.filter((g) => !mutes.includes(g)),
          )
        : null,
    [summary, catalog, tabs, vantiosActions, mutes],
  );
  const summaryFailed =
    setsQuery.isError || mutingQuery.isError || objectCatalogQuery.isError || tabCatalogQuery.isError || actionsFailed(vantios);
  const retrySummary = () => {
    void setsQuery.refetch();
    if (mutingKey !== null) void mutingQuery.refetch();
    void objectCatalogQuery.refetch();
    void tabCatalogQuery.refetch();
    void vantios.refetch();
  };

  const discard = () => {
    setSetsDraft(null);
    setMutesDraft(null);
    setAppDraft(undefined);
    setAppError(null);
  };

  const commit = (next: PermissionSetGroupDto) => {
    setSaved(next);
    onGroupUpdated(next);
    return next;
  };

  // The name has its own window and request: the changes not saved yet stay as they are.
  const saveName = async (label: string, description: string | null) => {
    const updated = await updatePermissionSetGroup(saved.key, { label, description });
    const next = commit({
      ...saved,
      ...updated,
      componentSets: Array.isArray(updated.componentSets) ? updated.componentSets : saved.componentSets,
    });
    accessChanged(queryClient);
    toast({ title: `Guardaste los cambios de «${next.label}».`, type: 'success' });
  };

  const saveRef = useRef<() => void>(() => {});
  const save = async () => {
    if (saving || !dirty) return;
    if ((setsDirty || mutesDirty) && !(setsReady && mutingReady)) return;
    setSaving(true);
    setAppError(null);
    let current = saved;
    const done: string[] = [];
    try {
      // Order: add sets, take sets out, then fix the exception, then the group. Taking a set out never
      // revalidates the exception (it only becomes inert), while shrinking the exception first and
      // failing to take the set out would give the silenced permissions back. So a failure at any
      // step can only leave an extra, inert exception, never a lost one.
      if (setsDirty) {
        for (const key of includedKeys.filter((k) => !baseKeys.includes(k))) {
          current = commit(await addPermissionSetToGroup(current.key, key));
          done.push('conjuntos agregados');
        }
        for (const key of baseKeys.filter((k) => !includedKeys.includes(k))) {
          current = commit(await removePermissionSetFromGroup(current.key, key));
          done.push('conjuntos quitados');
        }
      }
      if (mutesDirty) {
        const currentMutingKey = current.mutingSetKey ?? null;
        if (mutes.length === 0 && currentMutingKey) {
          await deleteMutingSet(currentMutingKey);
          queryClient.removeQueries({ queryKey: mutingSetKeyOf(currentMutingKey) });
          current = commit({ ...current, mutingSetKey: null });
        } else if (mutes.length > 0 && !currentMutingKey) {
          let created: MutingSetDto | null = null;
          for (let attempt = 0; created === null; attempt++) {
            try {
              created = await createMutingSet({
                key: mutingSetKeyFor(current.key, attempt),
                label: `Excepción de ${current.label}`,
                permissionSetGroupKey: current.key,
                mutes: [...mutes].sort(),
              });
            } catch (e) {
              if ((e as { code?: string }).code !== 'DUPLICATE_MUTING_SET' || attempt >= 4) throw e;
            }
          }
          queryClient.setQueryData(mutingSetKeyOf(created.key), created);
          current = commit({ ...current, mutingSetKey: created.key });
        } else if (currentMutingKey) {
          const updated = await updateMutingSet(currentMutingKey, {
            label: muting?.label ?? `Excepción de ${current.label}`,
            description: muting?.description ?? null,
            mutes: [...mutes].sort(),
          });
          queryClient.setQueryData(mutingSetKeyOf(currentMutingKey), updated);
        }
        done.push('excepciones');
      }
      if (appDirty) {
        // Absent = unchanged, null = clear (PUT is partial).
        const updated = await updatePermissionSetGroup(current.key, { defaultAppSlug: app });
        done.push('datos del grupo');
        current = commit({
          ...current,
          ...updated,
          componentSets: Array.isArray(updated.componentSets) ? updated.componentSets : current.componentSets,
        });
      }
      discard();
      toast({ title: `Guardaste los cambios de «${current.label}».`, type: 'success' });
    } catch (err) {
      const pointerError = fieldErrorFor(err, '/defaultAppSlug');
      if (pointerError) {
        setAppError(pointerError);
        openTab('resumen');
      }
      const code = (err as { code?: string } | null)?.code;
      const reason =
        code === 'DUPLICATE_MUTING_SET'
          ? 'No se pudo crear la excepción: ya existe otra con un identificador parecido.'
          : code === 'GROUP_HAS_MUTING_SET'
            ? 'Este grupo ya tiene una excepción creada desde otro lado. Recargá la página.'
            : fieldErrorFor(err, '/key')
              ? 'No se pudo crear la excepción: el identificador del grupo no es válido para una excepción.'
              : null;
      const saveddone = [...new Set(done)];
      const progress =
        saveddone.length > 0
          ? `Ya se guardó: ${saveddone.join(', ')}. Lo que falta sigue acá: reintentá.`
          : 'No se guardó nada todavía. Tus cambios siguen acá.';
      toast({
        title: 'No se pudo guardar. Reintentá.',
        description: reason ? `${reason} ${progress}` : progress,
        type: 'error',
        action: { label: 'Reintentar', onClick: () => saveRef.current() },
      });
    } finally {
      setSaving(false);
      // Also after a partial save: what was saved is already in force.
      accessChanged(queryClient);
    }
  };

  // Layout effect, not a passive one: the «Reintentar» toast calls `saveRef.current`, and a passive effect
  // can run after the screen already shows the toast, leaving a click on the previous `save` (with
  // `saving` still true), which silently does nothing.
  useLayoutEffect(() => {
    saveRef.current = () => void save();
  });

  return (
    <div className="space-y-4">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Grupos de conjuntos', href: LIST_HREF },
          { label: saved.label },
        ]}
        title={saved.label}
        badge={
          <button type="button" className={setupBtn} disabled={saving} onClick={() => setEditingName(true)}>
            <Pencil className="size-4" aria-hidden="true" />
            Editar
          </button>
        }
        description={plainDescription(saved.description) ?? 'Sin descripción.'}
      />
      <SetupTabs
        label="Secciones del grupo"
        prefix="psg"
        tabs={TABS.map((t) => ({ id: t.id, label: t.label, dirty: dirtyTab[t.id] }))}
        value={tab}
        onChange={openTab}
      />

      <div role="tabpanel" id={setupPanelId('psg', tab)} aria-labelledby={setupTabId('psg', tab)}>
        {tab === 'resumen' ? (
          <GroupSummaryTab
            group={saved}
            setNames={includedKeys.map(
              (k) => allSets?.find((set) => set.key === k)?.label ?? saved.componentSets.find((c) => c.key === k)?.label ?? k,
            )}
            result={summary}
            figures={figures}
            appOpens={summary && app ? isEntered(summary.union.filter((g) => !mutes.includes(g)), app) : undefined}
            phraseOf={phraseOf}
            onRetry={summaryFailed ? retrySummary : undefined}
            app={app}
            onAppChange={setAppDraft}
            appError={appError}
            saving={saving}
            onClone={onClone}
            onDelete={onDelete}
          />
        ) : null}
        {tab === 'conjuntos' ? (
          <div className="space-y-4">
            <IncludedSetsSection
              includedKeys={includedKeys}
              allSets={allSets}
              failed={setsQuery.isError}
              onRetry={() => void setsQuery.refetch()}
              knownLabels={Object.fromEntries(saved.componentSets.map((c) => [c.key, c.label]))}
              onAdd={(key) => setSetsDraft([...includedKeys, key])}
              onRemove={(key) => setSetsDraft(includedKeys.filter((k) => k !== key))}
              removeDisabled={!(setsReady && mutingReady)}
              removeBlockedReason={
                setsQuery.isError
                  ? 'No se pueden quitar conjuntos porque no se pudieron cargar los conjuntos de permisos.'
                  : mutingQuery.isError
                    ? 'No se pueden quitar conjuntos porque no se pudieron cargar las excepciones del grupo.'
                    : null
              }
            />
            <ExceptionsSection
              mutes={mutes}
              candidates={candidates}
              phraseOf={phraseOf}
              allowedBy={allowedBy}
              loading={!setsReady || !mutingReady}
              failed={mutingQuery.isError || setsQuery.isError}
              failedMessage={
                mutingQuery.isError
                  ? 'No se pudieron cargar las excepciones del grupo. Hasta que carguen no se pueden editar.'
                  : 'No se pudieron cargar los conjuntos de permisos, así que no se pueden editar las excepciones.'
              }
              // The draft keeps the exceptions of sets taken out, so adding the set back restores them.
              onAdd={(key) => setMutesDraft([...wanted, key])}
              onRemove={(key) => setMutesDraft(wanted.filter((k) => k !== key))}
            />
          </div>
        ) : null}
        {tab === 'personas' ? <SetPeople kind="group" setKey={saved.key} setLabel={saved.label} /> : null}
      </div>

      <SaveBar dirty={dirty} saving={saving} dirtyTabs={dirtyNames} onDiscard={discard} onSave={() => void save()} />

      {editingName ? (
        <MetaWindow
          internalName={saved.key}
          modifiedBy={saved.lastModifiedBy ?? undefined}
          updatedAt={saved.updatedAt}
          label={saved.label}
          description={saved.description ?? ''}
          about="Cómo se muestra este grupo."
          onSave={saveName}
          onClose={() => setEditingName(false)}
        />
      ) : null}

      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="Tenés cambios sin guardar"
        description={`Cambios sin guardar en «${saved.label}».`}
        message={`Tenés cambios sin guardar en «${saved.label}». Si salís ahora, se pierden.`}
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
        destructive
      />
    </div>
  );
}
