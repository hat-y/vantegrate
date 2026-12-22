'use client';

import { listPermissionSetGroups } from '../permissions/client';
import { LoadFailure } from './ui/LoadFailure';
import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  PermissionSetGroupDetail,
  groupDetailPaneSearchParams,
  type GroupDetailPane,
} from './PermissionSetGroupDetail';
import {
  deletePermissionSetGroup,
} from '../permissions/client';
import type {
  PermissionSetGroupDto,
  SetupApiError,
} from '../permissions/types';
import { SetupPageHeader, setupBtnPrimary } from './ui';
import { GroupFormModal } from './permission-set-groups/GroupFormModal';
import { PermissionSetGroupList } from './permission-set-groups/PermissionSetGroupList';

export interface PermissionSetGroupsPageProps {
  initialGroups: PermissionSetGroupDto[];
  initialError?: SetupApiError | null;
  startCreate?: boolean;
  initialKey?: string | null;
  /** The tab a deep link opens. */
  initialPane?: GroupDetailPane;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'detail'; group: PermissionSetGroupDto };

function normalizeGroup(
  raw: PermissionSetGroupDto,
  fallback?: Partial<PermissionSetGroupDto>,
): PermissionSetGroupDto {
  return {
    id: raw.id,
    key: raw.key,
    label: raw.label ?? fallback?.label ?? '',
    description:
      raw.description === undefined
        ? (fallback?.description ?? null)
        : raw.description,
    componentSets: Array.isArray(raw.componentSets)
      ? raw.componentSets
      : (fallback?.componentSets ?? []),
    createdAt: raw.createdAt ?? fallback?.createdAt,
    updatedAt: raw.updatedAt ?? fallback?.updatedAt,
    createdBy:
      raw.createdBy !== undefined
        ? raw.createdBy
        : (fallback?.createdBy ?? null),
    lastModifiedBy:
      raw.lastModifiedBy !== undefined
        ? raw.lastModifiedBy
        : (fallback?.lastModifiedBy ?? null),
    mutingSetKey:
      raw.mutingSetKey !== undefined
        ? raw.mutingSetKey
        : (fallback?.mutingSetKey ?? null),
    defaultAppSlug:
      raw.defaultAppSlug !== undefined
        ? raw.defaultAppSlug
        : (fallback?.defaultAppSlug ?? null),
    peopleAssigned: raw.peopleAssigned ?? fallback?.peopleAssigned,
  };
}

const LIST_HREF = '/setup/administracion/permission-set-groups';
const BASE_CRUMBS = [{ label: 'Configuración', href: '/setup' }, { label: 'Personas y acceso' }];

/**
 * Setup → Personas y acceso → Grupos de conjuntos.
 *
 * List (search, clone, delete with a confirmation) and the group's own screen; creating and cloning
 * happen in a modal.
 */
export function PermissionSetGroupsPage({
  initialGroups,
  initialError = null,
  startCreate = false,
  initialKey = null,
  initialPane,
}: PermissionSetGroupsPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [groups, setGroups] = useState(initialGroups);
  const [mode, setMode] = useState<Mode>(() => {
    if (initialKey) {
      const found = initialGroups.find((item) => item.key === initialKey);
      if (found) return { kind: 'detail', group: found };
    }
    return { kind: 'list' };
  });
  // `null`: closed. A `null` source is «Nuevo grupo».
  const [form, setForm] = useState<{ source: PermissionSetGroupDto | null } | null>(() =>
    startCreate ? { source: null } : null,
  );
  const [deleting, setDeleting] = useState<PermissionSetGroupDto | null>(null);

  // The crumb «Grupos de conjuntos» is a link: when the URL loses its `key`, the list is back.
  const urlKey = searchParams.get('key');
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    if (!urlKey && mode.kind === 'detail') setMode({ kind: 'list' });
  }

  // A failed load is not an empty list: it says so until a retry brings the list.
  const [loadError, setLoadError] = useState<string | null>(() =>
    initialError ? userMessage(initialError, 'No se pudieron cargar los grupos de conjuntos.') : null,
  );
  const [retrying, setRetrying] = useState(false);
  const retryLoad = async () => {
    setRetrying(true);
    try {
      setGroups(await listPermissionSetGroups());
      setLoadError(null);
    } catch (err) {
      setLoadError(userMessage(err, 'No se pudieron cargar los grupos de conjuntos.'));
    } finally {
      setRetrying(false);
    }
  };

  const goList = () => {
    setMode({ kind: 'list' });
    router.push(LIST_HREF, { scroll: false });
  };

  const openCreate = () => setForm({ source: null });
  const openClone = (source: PermissionSetGroupDto) => setForm({ source });

  const pushDetailUrl = (groupKey: string, pane: GroupDetailPane) => {
    const params = new URLSearchParams();
    params.set('key', groupKey);
    for (const [k, v] of Object.entries(groupDetailPaneSearchParams(pane))) {
      params.set(k, v);
    }
    router.replace(`${LIST_HREF}?${params.toString()}`, { scroll: false });
  };

  const openDetail = (group: PermissionSetGroupDto) => {
    setMode({ kind: 'detail', group });
    pushDetailUrl(group.key, { id: 'overview' });
  };

  const handleCreated = (created: PermissionSetGroupDto) => {
    const normalized = normalizeGroup(created);
    setGroups((prev) => [...prev, normalized].sort((a, b) => a.key.localeCompare(b.key)));
    setForm(null);
    openDetail(normalized);
  };

  const confirmDelete = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    try {
      await deletePermissionSetGroup(target.key);
    } catch (err) {
      toast({ title: userMessage(err, `No se pudo eliminar «${target.label}».`), type: 'error' });
      return;
    }
    setGroups((prev) => prev.filter((item) => item.key !== target.key));
    if (mode.kind === 'detail' && mode.group.key === target.key) goList();
    toast({ title: `Eliminaste el grupo «${target.label}».`, type: 'success' });
  };

  return (
    <div className="space-y-6">
      {mode.kind === 'list' ? (
        <>
          <SetupPageHeader
            crumbs={[...BASE_CRUMBS, { label: 'Grupos de conjuntos' }]}
            title="Grupos de conjuntos"
            description="Da varios permisos de una vez a un equipo: un grupo suma conjuntos, puede restar algunos permisos y se asigna a las personas."
            actions={
              <button type="button" onClick={openCreate} className={setupBtnPrimary}>
                Nuevo grupo
              </button>
            }
          />
          {loadError ? (
            <LoadFailure message={loadError} busy={retrying} onRetry={() => void retryLoad()} />
          ) : (
            <PermissionSetGroupList
              groups={groups}
              onOpen={openDetail}
              onClone={openClone}
              onDelete={setDeleting}
              onCreate={openCreate}
            />
          )}
        </>
      ) : null}

      {mode.kind === 'detail' ? (
        <PermissionSetGroupDetail
          group={mode.group}
          onGroupUpdated={(next) => {
            const normalized = normalizeGroup(next, mode.group);
            setGroups((prev) => prev.map((item) => (item.key === normalized.key ? normalized : item)));
            setMode({ kind: 'detail', group: normalized });
          }}
          pane={initialPane}
          onPaneChange={(pane) => pushDetailUrl(mode.group.key, pane)}
          onClone={() => openClone(mode.group)}
          onDelete={() => setDeleting(mode.group)}
        />
      ) : null}

      {form ? (
        <GroupFormModal
          key={form.source?.key ?? 'new'}
          source={form.source}
          takenKeys={groups.map((g) => g.key)}
          onClose={() => setForm(null)}
          onCreated={handleCreated}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
        title={`Eliminar «${deleting?.label ?? ''}»`}
        description="Elimina el grupo de conjuntos de permisos."
        message={`¿Querés eliminar el grupo «${deleting?.label ?? ''}»? Las personas que lo tienen dejan de recibir los permisos que daba. Los conjuntos que incluye no se borran. No se puede deshacer.`}
        confirmLabel="Eliminar"
        destructive
      />
    </div>
  );
}
