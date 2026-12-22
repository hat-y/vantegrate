'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PERMISSION_SET_GROUPS_KEY,
  accessChanged,
  permissionSetGroupsQuery,
  prefetchPermissionPage,
} from '../queryKeys';
import { LoadFailure } from './ui/LoadFailure';
import { userMessage } from '@/core/lib/errors/userError';
import React, { useState } from 'react';
import { Plus } from 'lucide-react';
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
  const queryClient = useQueryClient();
  // Same as the list of sets: the server's answer first, then a list like any other.
  const query = useQuery({
    ...permissionSetGroupsQuery,
    initialData: initialError ? undefined : initialGroups,
    staleTime: 5_000,
    enabled: (q) => !initialError || q.state.data !== undefined,
  });
  const groups = query.data ?? initialGroups;
  const setGroups = (change: (prev: PermissionSetGroupDto[]) => PermissionSetGroupDto[]) =>
    queryClient.setQueryData<PermissionSetGroupDto[]>(PERMISSION_SET_GROUPS_KEY, (prev) => change(prev ?? []));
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

  // The URL says which group is open (crumb, back and forward move between it and the list).
  const urlKey = searchParams.get('key');
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    const found = urlKey ? groups.find((item) => item.key === urlKey) : undefined;
    if (found) setMode({ kind: 'detail', group: found });
    else if (!urlKey && mode.kind === 'detail') setMode({ kind: 'list' });
  }

  const loadFailure = query.error ?? initialError;
  const loadError =
    query.data === undefined && loadFailure
      ? userMessage(loadFailure, 'No se pudieron cargar los grupos de conjuntos.')
      : null;

  const goList = () => {
    setMode({ kind: 'list' });
    router.push(LIST_HREF, { scroll: false });
  };

  const openCreate = () => setForm({ source: null });
  const openClone = (source: PermissionSetGroupDto) => setForm({ source });

  const pushDetailUrl = (groupKey: string, pane: GroupDetailPane, push = false) => {
    const params = new URLSearchParams();
    params.set('key', groupKey);
    for (const [k, v] of Object.entries(groupDetailPaneSearchParams(pane))) {
      params.set(k, v);
    }
    router[push ? 'push' : 'replace'](`${LIST_HREF}?${params.toString()}`, { scroll: false });
  };

  const openDetail = (group: PermissionSetGroupDto) => {
    setMode({ kind: 'detail', group });
    pushDetailUrl(group.key, { id: 'overview' }, true);
  };

  const handleCreated = (created: PermissionSetGroupDto) => {
    const normalized = normalizeGroup(created);
    setGroups((prev) => [...prev, normalized].sort((a, b) => a.key.localeCompare(b.key)));
    setForm(null);
    openDetail(normalized);
    accessChanged(queryClient);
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
    accessChanged(queryClient);
    toast({ title: `Eliminaste el grupo «${target.label}».`, type: 'success' });
  };

  return (
    <div className="space-y-6">
      {mode.kind === 'list' ? (
        <>
          <SetupPageHeader
            crumbs={[...BASE_CRUMBS, { label: 'Grupos de conjuntos' }]}
            title="Grupos de conjuntos"
            description="Reúnen varios conjuntos para darlos de una vez."
            actions={
              <button type="button" onClick={openCreate} className={setupBtnPrimary}>
                <Plus className="size-4" aria-hidden="true" />
                Nuevo grupo
              </button>
            }
          />
          {loadError ? (
            <LoadFailure message={loadError} busy={query.isFetching} onRetry={() => void query.refetch()} />
          ) : (
            <PermissionSetGroupList
              groups={groups}
              onOpen={openDetail}
              onClone={openClone}
              onDelete={setDeleting}
              onCreate={openCreate}
              onIntent={(group) => prefetchPermissionPage(queryClient, group)}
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
        description="No hay vuelta atrás."
        message="Las personas del grupo dejan de recibir los permisos que daba. Los conjuntos que incluye no se borran."
        confirmLabel="Eliminar grupo"
        destructive
      />
    </div>
  );
}
