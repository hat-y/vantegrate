'use client';

import React, { useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import {
  PermissionSetDetail,
  detailPaneSearchParams,
  parseDetailPane,
  type DetailNavContext,
  type DetailPane,
} from './PermissionSetDetail';
import type { PermissionSetDto, SetupApiError } from '../permissions/types';
import { ClonePermissionSetModal } from './permission-sets/ClonePermissionSetModal';
import { DeletePermissionSetDialog } from './permission-sets/DeletePermissionSetDialog';
import { PermissionSetList } from './permission-sets/PermissionSetList';
import { setupBtn, setupBtnPrimary } from './ui/controls';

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
  initialPane = { id: 'overview' },
}: PermissionSetsPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [sets, setSets] = useState(initialSets);
  const [mode, setMode] = useState<Mode>(() => {
    if (initialKey) {
      const found = initialSets.find((s) => s.key === initialKey);
      if (found) return { kind: 'detail', set: found };
    }
    return { kind: 'list' };
  });
  const [pending, startTransition] = useTransition();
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
      }),
    [searchParams],
  );
  const [detailNav, setDetailNav] = useState<DetailNavContext>({
    pane: detailPane,
    goOverview: () => {},
    goObjectSettings: () => {},
  });

  const notifySuccess = (title: string) => {
    toast({ title, type: 'success' });
  };
  const notifyError = (title: string) => {
    toast({ title, type: 'error' });
  };

  useEffect(() => {
    if (initialError?.message) {
      toast({ title: initialError.message, type: 'error' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show once on mount
  }, []);

  const detailHeading = useMemo(() => {
    if (mode.kind !== 'detail') return null;
    const setLabel = mode.set.label;
    switch (detailNav.pane.id) {
      case 'object-settings':
        return {
          title: 'Configuración de objetos',
          subtitle: `Configuración de objetos y Configuración de pestañas del conjunto de permisos “${setLabel}”.`,
          crumb: 'Configuración de objetos',
        };
      case 'object':
        return {
          title: detailNav.objectLabel ?? detailNav.pane.resource,
          subtitle: `Permisos de objeto, campo y Configuración de pestañas · ${setLabel}`,
          crumb: detailNav.objectLabel ?? detailNav.pane.resource,
        };
      case 'tab':
        return {
          title: detailNav.tabLabel ?? detailNav.pane.tabId,
          subtitle: `Configuración de pestañas y permisos de funcionalidad · ${setLabel}`,
          crumb: detailNav.tabLabel ?? detailNav.pane.tabId,
        };
      case 'vantios':
        return {
          title: 'VantiOS · Acciones',
          subtitle: `Acciones de VantiOS que puede usar el conjunto de permisos “${setLabel}”.`,
          crumb: 'VantiOS',
        };
      case 'assignments':
        return {
          title: 'Administrar asignaciones',
          subtitle: `Usuarios del sistema para asignar o quitar el conjunto de permisos “${setLabel}”.`,
          crumb: 'Asignaciones',
        };
      default:
        return {
          title: setLabel,
          subtitle:
            'Resumen del conjunto de permisos. Editá la metadata, administrá asignaciones o abrí Aplicaciones → Configuración de objetos.',
          crumb: setLabel,
        };
    }
  }, [mode, detailNav]);

  const runPending = (fn: () => Promise<void>) => {
    startTransition(() => {
      void fn();
    });
  };

  const goList = () => {
    setMode({ kind: 'list' });
    router.push('/setup/administracion/permission-sets');
  };

  const openCreate = () => setCloneState({ source: null });
  const openClone = (source: PermissionSetDto) => setCloneState({ source });

  const pushDetailUrl = (setKey: string, pane: DetailPane) => {
    const params = new URLSearchParams();
    params.set('key', setKey);
    for (const [k, v] of Object.entries(detailPaneSearchParams(pane))) {
      params.set(k, v);
    }
    router.replace(
      `/setup/administracion/permission-sets?${params.toString()}`,
    );
  };

  const openDetail = (set: PermissionSetDto) => {
    const pane: DetailPane = { id: 'overview' };
    setDetailNav((prev) => ({ ...prev, pane }));
    setMode({ kind: 'detail', set });
    pushDetailUrl(set.key, pane);
  };

  const handleDetailPaneChange = (pane: DetailPane) => {
    if (mode.kind !== 'detail') return;
    pushDetailUrl(mode.set.key, pane);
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
      <header>
        <nav className="mb-2 text-xs text-text-muted" aria-label="Migas">
          <Link href="/setup" className="hover:text-primary">
            Configuración
          </Link>
          <span className="mx-1.5">/</span>
          <Link href="/setup/administracion" className="hover:text-primary">
            Administración
          </Link>
          <span className="mx-1.5">/</span>
          <span className="text-text-muted">Usuario</span>
          <span className="mx-1.5">/</span>
          {mode.kind === 'detail' ? (
            <>
              <button
                type="button"
                onClick={() => goList()}
                className="hover:text-primary"
              >
                Conjuntos de permisos
              </button>
              <span className="mx-1.5">/</span>
              {detailNav.pane.id === 'overview' ? (
                <span className="font-semibold text-text-main">
                  {mode.set.label}
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => detailNav.goOverview()}
                    className="hover:text-primary"
                  >
                    {mode.set.label}
                  </button>
                  <span className="mx-1.5">/</span>
                  {detailNav.pane.id === 'object' ||
                  detailNav.pane.id === 'tab' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => detailNav.goObjectSettings()}
                        className="hover:text-primary"
                      >
                        Configuración de objetos
                      </button>
                      <span className="mx-1.5">/</span>
                      <span className="font-semibold text-text-main">
                        {detailHeading?.crumb ??
                          detailNav.objectLabel ??
                          detailNav.tabLabel}
                      </span>
                    </>
                  ) : (
                    <span className="font-semibold text-text-main">
                      {detailHeading?.crumb ?? mode.set.label}
                    </span>
                  )}
                </>
              )}
            </>
          ) : (
            <span className="font-semibold text-text-main">Conjuntos de permisos</span>
          )}
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-text-main">
              {mode.kind === 'detail'
                ? (detailHeading?.title ?? mode.set.label)
                : 'Conjuntos de permisos'}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-text-muted">
              {mode.kind === 'list'
                ? 'Cada conjunto es un rol: lo que una persona puede ver y hacer. Se asignan a personas o a grupos.'
                : (detailHeading?.subtitle ?? '')}
            </p>
          </div>
          {mode.kind === 'list' ? (
            <button type="button" onClick={openCreate} className={setupBtnPrimary}>
              Nuevo conjunto
            </button>
          ) : mode.kind === 'detail' && detailNav.pane.id === 'overview' ? (
            <button type="button" onClick={() => goList()} className={setupBtn}>
              Volver al listado
            </button>
          ) : null}
        </div>
      </header>

      {mode.kind === 'list' ? (
        <PermissionSetList
          sets={sets}
          onOpen={openDetail}
          onClone={openClone}
          onDelete={setDeleting}
          onCreate={openCreate}
        />
      ) : null}

      {mode.kind === 'detail' ? (
        <PermissionSetDetail
          set={mode.set}
          pending={pending}
          onPending={runPending}
          onSetUpdated={(next) => {
            const normalized = normalizeSet(next, mode.set);
            setSets((prev) =>
              prev.map((s) => (s.key === normalized.key ? normalized : s)),
            );
            setMode({ kind: 'detail', set: normalized });
          }}
          onClone={() => openClone(mode.set)}
          onDelete={() => setDeleting(mode.set)}
          onError={(message) => {
            if (message) notifyError(message);
          }}
          onStatus={(message) => {
            if (message) notifySuccess(message);
          }}
          onNavContextChange={setDetailNav}
          pane={detailPane}
          onPaneChange={handleDetailPaneChange}
        />
      ) : null}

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
