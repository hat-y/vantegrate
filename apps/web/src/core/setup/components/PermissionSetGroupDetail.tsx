'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { useVantiosActions } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  addPermissionSetToGroup,
  createMutingSet,
  deleteMutingSet,
  fetchObjectCatalog,
  fetchTabCatalog,
  getMutingSet,
  listPermissionSets,
  removePermissionSetFromGroup,
  updateMutingSet,
  updatePermissionSetGroup,
} from '../permissions/client';
import { formatAuditDate } from '../permissions/formatAuditDate';
import { FALLBACK_OBJECT_CATALOG, type SetupObjectCatalog } from '../permissions/objectCatalog';
import type { TabCatalogEntry } from '../permissions/tabCatalog';
import { fieldErrorFor } from '../permissions/types';
import type { PermissionSetGroupDto } from '../permissions/types';
import { DefaultAppSelect } from './DefaultAppSelect';
import { grantPhrase, type CatalogContext } from './permission-catalog/catalogRows';
import { sameGrants } from './permission-set-detail/model';
import { effectiveResult, unionOf } from './permission-set-groups/effective';
import { ExceptionsSection } from './permission-set-groups/ExceptionsSection';
import { GroupPeopleSection } from './permission-set-groups/GroupPeopleSection';
import { IncludedSetsSection } from './permission-set-groups/IncludedSetsSection';
import { ResultSection } from './permission-set-groups/ResultSection';
import { SaveBar, SetupField, SetupPageHeader, SetupSection, setupBtn, setupInput, useUnsavedChangesGuard } from './ui';

export type { GroupDetailPane } from '../permissions/detailPane';
export { groupDetailPaneSearchParams, parseGroupDetailPane } from '../permissions/detailPane';

const LIST_HREF = '/setup/administracion/permission-set-groups';
const EMPTY_TABS: TabCatalogEntry[] = [];

export interface PermissionSetGroupDetailProps {
  group: PermissionSetGroupDto;
  onGroupUpdated: (group: PermissionSetGroupDto) => void;
  onClone: () => void;
  onDelete: () => void;
}

/**
 * A group of permission sets: header, five sections and ONE save bar. «Conjuntos incluidos»,
 * «Excepciones», «Al entrar se abre» and the name are one draft; «Guardar cambios» sends the
 * requests the endpoints need (components, the exception set, the group). The draft lives only while
 * this group is open. The people section acts at once, like the set's «Personas».
 */
export function PermissionSetGroupDetail(props: PermissionSetGroupDetailProps) {
  return <PermissionSetGroupDetailInner key={props.group.key} {...props} />;
}

function PermissionSetGroupDetailInner({ group, onGroupUpdated, onClone, onDelete }: PermissionSetGroupDetailProps) {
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
  const [metaDraft, setMetaDraft] = useState<{ label: string; description: string } | null>(null);
  const [appError, setAppError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const mutingKey = saved.mutingSetKey ?? null;
  const mutingQuery = useQuery({
    queryKey: ['setup', 'muting-set', mutingKey],
    queryFn: () => getMutingSet(mutingKey as string),
    enabled: mutingKey !== null,
    retry: false,
  });
  const setsQuery = useQuery({ queryKey: ['setup', 'permission-sets'], queryFn: listPermissionSets, retry: false });
  const objectCatalogQuery = useQuery({ queryKey: ['setup', 'object-catalog'], queryFn: fetchObjectCatalog, retry: false });
  const tabCatalogQuery = useQuery({ queryKey: ['setup', 'tab-catalog'], queryFn: fetchTabCatalog, retry: false });
  const vantios = useVantiosActions();

  const catalog = useMemo<SetupObjectCatalog>(
    () => objectCatalogQuery.data ?? { objects: [...FALLBACK_OBJECT_CATALOG], fields: [] },
    [objectCatalogQuery.data],
  );
  const tabs = tabCatalogQuery.data?.tabs ?? EMPTY_TABS;
  const vantiosActions = vantios.isSuccess ? vantios.data : undefined;
  const ctx = useMemo<CatalogContext>(
    () => ({ catalog, tabs, actions: vantiosActions ?? [] }),
    [catalog, tabs, vantiosActions],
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
  // Taking a set out also drops the exceptions that only made sense for what it gave.
  const wanted = mutesDraft ?? baseMutes;
  const mutes = useMemo(
    () => (setsReady && setsDirty ? wanted.filter((m) => union.includes(m)) : wanted),
    [setsReady, setsDirty, wanted, union],
  );
  const mutesDirty = mutingReady && !sameGrants(mutes, baseMutes);

  const label = metaDraft?.label ?? saved.label;
  const description = metaDraft?.description ?? saved.description ?? '';
  const metaDirty =
    metaDraft !== null &&
    (metaDraft.label.trim() !== saved.label.trim() || metaDraft.description.trim() !== (saved.description ?? '').trim());
  const savedApp = saved.defaultAppSlug ?? null;
  const app = appDraft === undefined ? savedApp : appDraft;
  const appDirty = appDraft !== undefined && appDraft !== savedApp;

  const dirtyNames = [
    setsDirty ? 'Conjuntos incluidos' : null,
    mutesDirty ? 'Excepciones' : null,
    appDirty ? 'Al entrar se abre' : null,
    metaDirty ? 'Datos del grupo' : null,
  ].filter((n): n is string => n !== null);
  const dirty = dirtyNames.length > 0;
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
  const candidates = union.filter((g) => !mutes.includes(g));

  const discard = () => {
    setSetsDraft(null);
    setMutesDraft(null);
    setAppDraft(undefined);
    setMetaDraft(null);
    setAppError(null);
  };

  const commit = (next: PermissionSetGroupDto) => {
    setSaved(next);
    onGroupUpdated(next);
    return next;
  };

  const saveRef = useRef<() => void>(() => {});
  const save = async () => {
    if (saving || !dirty) return;
    if (!label.trim()) return;
    setSaving(true);
    setAppError(null);
    let current = saved;
    try {
      // Add sets first, so an exception on what they give is valid; take sets out last, after the
      // exception stopped naming what they gave.
      if (setsDirty) {
        for (const key of includedKeys.filter((k) => !baseKeys.includes(k))) {
          current = commit(await addPermissionSetToGroup(current.key, key));
        }
      }
      if (mutesDirty) {
        const currentMutingKey = current.mutingSetKey ?? null;
        if (mutes.length === 0 && currentMutingKey) {
          await deleteMutingSet(currentMutingKey);
          queryClient.removeQueries({ queryKey: ['setup', 'muting-set', currentMutingKey] });
          current = commit({ ...current, mutingSetKey: null });
        } else if (mutes.length > 0 && !currentMutingKey) {
          const created = await createMutingSet({
            key: `${current.key}-muting`,
            label: `Excepción de ${current.label}`,
            permissionSetGroupKey: current.key,
            mutes: [...mutes].sort(),
          });
          queryClient.setQueryData(['setup', 'muting-set', created.key], created);
          current = commit({ ...current, mutingSetKey: created.key });
        } else if (currentMutingKey) {
          const updated = await updateMutingSet(currentMutingKey, {
            label: muting?.label ?? `Excepción de ${current.label}`,
            description: muting?.description ?? null,
            mutes: [...mutes].sort(),
          });
          queryClient.setQueryData(['setup', 'muting-set', currentMutingKey], updated);
        }
      }
      if (setsDirty) {
        for (const key of baseKeys.filter((k) => !includedKeys.includes(k))) {
          current = commit(await removePermissionSetFromGroup(current.key, key));
        }
      }
      if (metaDirty || appDirty) {
        const updated = await updatePermissionSetGroup(current.key, {
          ...(metaDirty ? { label: label.trim(), description: description.trim() || null } : {}),
          // Absent = unchanged, null = clear (PUT is partial).
          ...(appDirty ? { defaultAppSlug: app } : {}),
        });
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
      if (pointerError) setAppError(pointerError);
      toast({
        title: 'No se pudo guardar. Reintentá.',
        description: 'Tus cambios siguen acá: no se perdió nada.',
        type: 'error',
        action: { label: 'Reintentar', onClick: () => saveRef.current() },
      });
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    saveRef.current = () => void save();
  });

  const modifiedBy = saved.lastModifiedBy?.trim();
  const labelError = label.trim() ? undefined : 'El nombre no puede quedar vacío.';

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Personas y acceso' },
          { label: 'Grupos de conjuntos', href: LIST_HREF },
          { label: saved.label },
        ]}
        title={saved.label}
        description={
          saved.description?.trim() ||
          'Da varios permisos de una vez a un equipo. Cada persona del grupo recibe todo lo que ves abajo.'
        }
        actions={
          <>
            <button type="button" className={setupBtn} onClick={onClone}>
              <Copy className="size-4" aria-hidden="true" />
              Clonar
            </button>
            <button type="button" className={`${setupBtn} text-status-danger`} onClick={onDelete}>
              <Trash2 className="size-4" aria-hidden="true" />
              Eliminar
            </button>
          </>
        }
      />
      <p className="-mt-4 text-sm text-text-muted" suppressHydrationWarning>
        <span className="font-mono text-text-main">{saved.key}</span>
        {modifiedBy ? ` · Modificado por ${modifiedBy}` : ''}
        {saved.updatedAt ? ` · ${formatAuditDate(saved.updatedAt)}` : ''}
      </p>

      <div className="grid gap-4 lg:grid-cols-2">
        <IncludedSetsSection
          includedKeys={includedKeys}
          allSets={allSets}
          failed={setsQuery.isError}
          onRetry={() => void setsQuery.refetch()}
          knownLabels={Object.fromEntries(saved.componentSets.map((c) => [c.key, c.label]))}
          onAdd={(key) => setSetsDraft([...includedKeys, key])}
          onRemove={(key) => setSetsDraft(includedKeys.filter((k) => k !== key))}
        />
        <ExceptionsSection
          mutes={mutes}
          candidates={candidates}
          phraseOf={phraseOf}
          loading={!setsReady || !mutingReady}
          failed={mutingQuery.isError || setsQuery.isError}
          onAdd={(key) => setMutesDraft([...mutes, key])}
          onRemove={(key) => setMutesDraft(mutes.filter((k) => k !== key))}
        />
      </div>

      <ResultSection
        result={result}
        loading={objectCatalogQuery.isPending || !mutingReady}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <SetupSection
          id="al-entrar-se-abre"
          title="Al entrar se abre"
          hint="Vale para todas las personas del grupo."
        >
          <DefaultAppSelect
            id="psg-default-app"
            value={app}
            onChange={(slug) => setAppDraft(slug)}
            disabled={saving}
            error={appError}
          />
        </SetupSection>
        <SetupSection id="datos-del-grupo" title="Datos del grupo">
          <SetupField id="psg-meta-label" label="Nombre" error={labelError}>
            {(aria) => (
              <input
                {...aria}
                className={setupInput}
                value={label}
                onChange={(e) => setMetaDraft({ label: e.target.value, description })}
                autoComplete="off"
              />
            )}
          </SetupField>
          <SetupField id="psg-meta-description" label="Descripción">
            {(aria) => (
              <textarea
                {...aria}
                rows={3}
                className={`${setupInput} min-h-20 resize-y`}
                value={description}
                onChange={(e) => setMetaDraft({ label, description: e.target.value })}
              />
            )}
          </SetupField>
        </SetupSection>
      </div>

      <GroupPeopleSection groupKey={saved.key} groupLabel={saved.label} />

      <SaveBar dirty={dirty} saving={saving} dirtyTabs={dirtyNames} onDiscard={discard} onSave={() => void save()} />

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
