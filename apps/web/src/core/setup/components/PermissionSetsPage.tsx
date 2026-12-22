'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSION_SETS_KEY, accessChanged, permissionSetsQuery, prefetchPermissionPage } from '../queryKeys';
import { LoadFailure } from './ui/LoadFailure';
import { userMessage } from '@/core/lib/errors/userError';
import React, { useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  PermissionSetDetail,
  detailPaneSearchParams,
  parseDetailPane,
  type DetailPane,
} from './PermissionSetDetail';
import type { PermissionSetDto, SetupApiError } from '../permissions/types';
import { ClonePermissionSetModal } from './permission-sets/ClonePermissionSetModal';
import { DeletePermissionSetDialog } from './permission-sets/DeletePermissionSetDialog';
import { PermissionSetList } from './permission-sets/PermissionSetList';
import { SetupPageHeader, setupBtnPrimary } from './ui';

export interface PermissionSetsPageProps {
  initialSets: PermissionSetDto[];
  initialError?: SetupApiError | null;
  startCreate?: boolean;
  initialKey?: string | null;
  /** @deprecated Prefer URL `pane` / `resource` / `tabId`; kept for SSR first paint. */
  initialPane?: DetailPane;
}

type Mode = { kind: 'list' } | { kind: 'detail'; set: PermissionSetDto };

/** The clone / new modal: `source: null` is «Nuevo conjunto». */
type CloneState = { source: PermissionSetDto | null } | null;

function normalizeSet(
  raw: PermissionSetDto,
  fallback?: Partial<PermissionSetDto>,
): PermissionSetDto {
  return {
    id: raw.id,
    key: raw.key,
    label: raw.label ?? fallback?.label ?? '',
    description:
      raw.description === undefined
        ? (fallback?.description ?? null)
        : raw.description,
    grants: Array.isArray(raw.grants)
      ? raw.grants
      : (fallback?.grants ?? []),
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
  };
}

/**
 * Setup → User → Conjuntos de permisos (Salesforce-shaped, Vantegrate chrome).
 *
 * List → New (metadata) → Detail overview → Configuración de objetos / Manage Assignments.
 */
export function PermissionSetsPage({
  initialSets,
  initialError = null,
  startCreate = false,
  initialKey = null,
}: PermissionSetsPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  // What the server painted is the first answer; after that the list is read like any other. A
  // failed load is not an empty list: it says so until a retry brings the list.
  const query = useQuery({
    ...permissionSetsQuery,
    initialData: initialError ? undefined : initialSets,
    staleTime: 5_000,
    enabled: (q) => !initialError || q.state.data !== undefined,
  });
  const sets = query.data ?? initialSets;
  const setSets = (change: (prev: PermissionSetDto[]) => PermissionSetDto[]) =>
    queryClient.setQueryData<PermissionSetDto[]>(PERMISSION_SETS_KEY, (prev) => change(prev ?? []));
  const [mode, setMode] = useState<Mode>(() => {
    if (initialKey) {
      const found = initialSets.find((s) => s.key === initialKey);
      if (found) return { kind: 'detail', set: found };
    }
    return { kind: 'list' };
  });
  const [cloneState, setCloneState] = useState<CloneState>(() =>
    startCreate ? { source: null } : null,
  );
  const [deleting, setDeleting] = useState<PermissionSetDto | null>(null);
  const detailPane = useMemo(
    () =>
      parseDetailPane({
        pane: searchParams.get('pane'),
        resource: searchParams.get('resource'),
        tabId: searchParams.get('tabId'),
        app: searchParams.get('app'),
      }),
    [searchParams],
  );
  // The URL says which set is open: its `key` going away (crumb, back) shows the list again, and
  // coming back (forward) shows the set.
  const urlKey = searchParams.get('key');
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    const found = urlKey ? sets.find((s) => s.key === urlKey) : undefined;
    if (found) setMode({ kind: 'detail', set: found });
    else if (!urlKey && mode.kind === 'detail') setMode({ kind: 'list' });
  }
  const openSet = mode.kind === 'detail' ? (sets.find((s) => s.key === mode.set.key) ?? mode.set) : null;

  const loadFailure = query.error ?? initialError;
  const loadError =
    query.data === undefined && loadFailure
      ? userMessage(loadFailure, 'No se pudieron cargar los conjuntos de permisos.')
      : null;

  const goList = () => {
    setMode({ kind: 'list' });
    router.push('/setup/administracion/permission-sets', { scroll: false });
  };

  const openCreate = () => setCloneState({ source: null });
  const openClone = (source: PermissionSetDto) => setCloneState({ source });

  const pushDetailUrl = (setKey: string, pane: DetailPane, push = false) => {
    const params = new URLSearchParams();
    params.set('key', setKey);
    for (const [k, v] of Object.entries(detailPaneSearchParams(pane))) {
      params.set(k, v);
    }
    router[push ? 'push' : 'replace'](`/setup/administracion/permission-sets?${params.toString()}`, { scroll: false });
  };

  const openDetail = (set: PermissionSetDto) => {
    const pane: DetailPane = { id: 'overview' };
    setMode({ kind: 'detail', set });
    // A new history entry: back returns to the list with its search and filters.
    pushDetailUrl(set.key, pane, true);
  };

  const handleDetailPaneChange = (pane: DetailPane, push?: boolean) => {
    if (mode.kind !== 'detail') return;
    pushDetailUrl(mode.set.key, pane, push);
  };

  const handleCreated = (created: PermissionSetDto) => {
    const normalized = normalizeSet(created, { grants: [], description: null });
    setSets((prev) =>
      [...prev.filter((s) => s.key !== normalized.key), normalized].sort((a, b) =>
        a.key.localeCompare(b.key),
      ),
    );
    setCloneState(null);
    openDetail(normalized);
    accessChanged(queryClient);
  };

  const handleDeleted = (deleted: PermissionSetDto) => {
    setSets((prev) => prev.filter((s) => s.key !== deleted.key));
    setDeleting(null);
    if (mode.kind === 'detail' && mode.set.key === deleted.key) goList();
    accessChanged(queryClient);
  };

  return (
    <div className="space-y-6">
      {openSet === null ? (
        <>
          <SetupPageHeader
            crumbs={[
              { label: 'Configuración', href: '/setup' },
              { label: 'Personas y acceso' },
              { label: 'Conjuntos de permisos' },
            ]}
            title="Conjuntos de permisos"
            description="Qué puede ver y hacer cada persona. Se asignan a usuarios o a grupos."
            actions={
              <button type="button" onClick={openCreate} className={setupBtnPrimary}>
                Nuevo conjunto
              </button>
            }
          />
          {loadError ? (
            <LoadFailure message={loadError} busy={query.isFetching} onRetry={() => void query.refetch()} />
          ) : (
            <PermissionSetList
              sets={sets}
              onOpen={openDetail}
              onClone={openClone}
              onDelete={setDeleting}
              onCreate={openCreate}
              onIntent={() => prefetchPermissionPage(queryClient)}
            />
          )}
        </>
      ) : (
        <PermissionSetDetail
          set={openSet}
          onSetUpdated={(next) => {
            const normalized = normalizeSet(next, openSet);
            setSets((prev) => prev.map((s) => (s.key === normalized.key ? normalized : s)));
            setMode({ kind: 'detail', set: normalized });
          }}
          onClone={() => openClone(openSet)}
          onDelete={() => setDeleting(openSet)}
          pane={detailPane}
          onPaneChange={handleDetailPaneChange}
        />
      )}

      <ClonePermissionSetModal
        key={cloneState?.source?.key ?? 'new'}
        open={cloneState !== null}
        source={cloneState?.source ?? null}
        onClose={() => setCloneState(null)}
        onCreated={handleCreated}
      />
      <DeletePermissionSetDialog
        set={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={handleDeleted}
        onCloneFirst={(set) => {
          setDeleting(null);
          openClone(set);
        }}
      />
    </div>
  );
}
