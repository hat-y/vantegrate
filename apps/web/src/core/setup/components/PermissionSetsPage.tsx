'use client';

import { listPermissionSets } from '../permissions/client';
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
  const [sets, setSets] = useState(initialSets);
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
  // The crumb «Conjuntos de permisos» is a link: when the URL loses its `key`, the list is back.
  const urlKey = searchParams.get('key');
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    if (!urlKey && mode.kind === 'detail') setMode({ kind: 'list' });
  }

  // A failed load is not an empty list: it says so until a retry brings the list.
  const [loadError, setLoadError] = useState<string | null>(() =>
    initialError ? userMessage(initialError, 'No se pudieron cargar los conjuntos de permisos.') : null,
  );
  const [retrying, setRetrying] = useState(false);
  const retryLoad = async () => {
    setRetrying(true);
    try {
      setSets(await listPermissionSets());
      setLoadError(null);
    } catch (err) {
      setLoadError(userMessage(err, 'No se pudieron cargar los conjuntos de permisos.'));
    } finally {
      setRetrying(false);
    }
  };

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
    pushDetailUrl(set.key, pane);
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
  };

  const handleDeleted = (deleted: PermissionSetDto) => {
    setSets((prev) => prev.filter((s) => s.key !== deleted.key));
    setDeleting(null);
    if (mode.kind === 'detail' && mode.set.key === deleted.key) goList();
  };

  return (
    <div className="space-y-6">
      {mode.kind === 'list' ? (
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
            <LoadFailure message={loadError} busy={retrying} onRetry={() => void retryLoad()} />
          ) : (
            <PermissionSetList
              sets={sets}
              onOpen={openDetail}
              onClone={openClone}
              onDelete={setDeleting}
              onCreate={openCreate}
            />
          )}
        </>
      ) : (
        <PermissionSetDetail
          set={mode.set}
          onSetUpdated={(next) => {
            const normalized = normalizeSet(next, mode.set);
            setSets((prev) => prev.map((s) => (s.key === normalized.key ? normalized : s)));
            setMode({ kind: 'detail', set: normalized });
          }}
          onClone={() => openClone(mode.set)}
          onDelete={() => setDeleting(mode.set)}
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
