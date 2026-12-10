'use client';

import React, { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useToast } from '@/core/components/ui/Toast';
import {
  PermissionSetGroupDetail,
  groupDetailPaneSearchParams,
  parseGroupDetailPane,
  type GroupDetailPane,
  type GroupNavContext,
} from './PermissionSetGroupDetail';
import {
  createPermissionSetGroup,
  deletePermissionSetGroup,
} from '../permissions/client';
import { fieldErrorFor } from '../permissions/types';
import type {
  PermissionSetGroupDto,
  SetupApiError,
} from '../permissions/types';
import { DefaultAppSelect } from './DefaultAppSelect';

export interface PermissionSetGroupsPageProps {
  initialGroups: PermissionSetGroupDto[];
  initialError?: SetupApiError | null;
  startCreate?: boolean;
  initialKey?: string | null;
  /** @deprecated Prefer URL `pane`; kept for SSR first paint. */
  initialPane?: GroupDetailPane;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'create'; cloneFrom?: PermissionSetGroupDto }
  | { kind: 'detail'; group: PermissionSetGroupDto };

function slugifyKey(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
}

function uniqueCloneKey(
  base: string,
  existing: ReadonlyArray<PermissionSetGroupDto>,
): string {
  let candidate = `${base}_clone`.slice(0, 40);
  let n = 2;
  const keys = new Set(existing.map((g) => g.key));
  while (keys.has(candidate)) {
    const suffix = `_clone${n}`;
    candidate = `${base.slice(0, Math.max(1, 40 - suffix.length))}${suffix}`;
    n += 1;
  }
  return candidate;
}

function matchesFind(group: PermissionSetGroupDto, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    group.label.toLowerCase().includes(q) ||
    group.key.toLowerCase().includes(q) ||
    (group.description ?? '').toLowerCase().includes(q)
  );
}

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
  };
}

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as SetupApiError).message);
  }
  return fallback;
}

/**
 * Setup → User → Grupos de conjuntos de permisos.
 *
 * List → Nuevo (metadata) → Detail → Conjuntos de permisos components / Assignments.
 */
export function PermissionSetGroupsPage({
  initialGroups,
  initialError = null,
  startCreate = false,
  initialKey = null,
  initialPane = { id: 'overview' },
}: PermissionSetGroupsPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [groups, setGroups] = useState(initialGroups);
  const [mode, setMode] = useState<Mode>(() => {
    if (startCreate) return { kind: 'create' };
    if (initialKey) {
      const found = initialGroups.find((g) => g.key === initialKey);
      if (found) return { kind: 'detail', group: found };
    }
    return { kind: 'list' };
  });
  const [pending, startTransition] = useTransition();
  const [listFind, setListFind] = useState('');
  const detailPane = useMemo(
    () => parseGroupDetailPane({ pane: searchParams.get('pane') }),
    [searchParams],
  );
  const [detailNav, setDetailNav] = useState<GroupNavContext>({
    pane: detailPane,
    goOverview: () => {},
  });

  const handleNavContextChange = useCallback((ctx: GroupNavContext) => {
    setDetailNav((prev) => {
      if (prev.pane.id === ctx.pane.id && prev.goOverview === ctx.goOverview) {
        return prev;
      }
      return ctx;
    });
  }, []);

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

  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [description, setDescription] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [cloneSetKeys, setCloneSetKeys] = useState<string[]>([]);
  const [defaultApp, setDefaultApp] = useState<string | null>(null);
  const [defaultAppError, setDefaultAppError] = useState<string | null>(null);

  const filteredGroups = useMemo(
    () => groups.filter((g) => matchesFind(g, listFind)),
    [groups, listFind],
  );

  const detailHeading = useMemo(() => {
    if (mode.kind !== 'detail') return null;
    const groupLabel = mode.group.label;
    switch (detailPane.id) {
      case 'components':
        return {
          title: 'Conjuntos de permisos',
          subtitle: `Componentes del grupo de conjuntos de permisos “${groupLabel}”.`,
          crumb: 'Conjuntos de permisos',
        };
      case 'assignments':
        return {
          title: 'Administrar asignaciones',
          subtitle: `Usuarios del sistema para asignar o quitar el grupo de conjuntos de permisos “${groupLabel}”.`,
          crumb: 'Asignaciones',
        };
      default:
        return {
          title: groupLabel,
          subtitle:
            'Resumen del grupo. Editá la metadata, administrá asignaciones o gestioná sus conjuntos de permisos.',
          crumb: groupLabel,
        };
    }
  }, [mode, detailPane]);

  const runPending = (fn: () => Promise<void>) => {
    startTransition(() => {
      void fn();
    });
  };

  const goList = () => {
    setMode({ kind: 'list' });
    router.push('/setup/administracion/permission-set-groups');
  };

  const openCreate = () => {
    setLabel('');
    setKey('');
    setDescription('');
    setKeyTouched(false);
    setCloneSetKeys([]);
    setDefaultApp(null);
    setDefaultAppError(null);
    setMode({ kind: 'create' });
    router.push('/setup/administracion/permission-set-groups?new=1');
  };

  const openClone = (source: PermissionSetGroupDto) => {
    setLabel(`Copia de ${source.label}`);
    setKey(uniqueCloneKey(source.key, groups));
    setDescription(source.description ?? '');
    setKeyTouched(true);
    setCloneSetKeys(source.componentSets.map((c) => c.key));
    setDefaultApp(source.defaultAppSlug ?? null);
    setDefaultAppError(null);
    setMode({ kind: 'create', cloneFrom: source });
    router.push('/setup/administracion/permission-set-groups?new=1');
  };

  const pushDetailUrl = useCallback(
    (groupKey: string, pane: GroupDetailPane) => {
      const params = new URLSearchParams();
      params.set('key', groupKey);
      for (const [k, v] of Object.entries(groupDetailPaneSearchParams(pane))) {
        params.set(k, v);
      }
      router.replace(
        `/setup/administracion/permission-set-groups?${params.toString()}`,
      );
    },
    [router],
  );

  const openDetail = (group: PermissionSetGroupDto) => {
    const pane: GroupDetailPane = { id: 'overview' };
    setDetailNav((prev) => ({ ...prev, pane }));
    setMode({ kind: 'detail', group });
    pushDetailUrl(group.key, pane);
  };

  const handleDetailPaneChange = useCallback(
    (pane: GroupDetailPane) => {
      if (mode.kind !== 'detail') return;
      pushDetailUrl(mode.group.key, pane);
    },
    [mode, pushDetailUrl],
  );

  const handleCreateSave = () => {
    setDefaultAppError(null);
    runPending(async () => {
      try {
        const created = await createPermissionSetGroup({
          key,
          label,
          description: description.trim() || null,
          initialSets: cloneSetKeys,
          ...(defaultApp ? { defaultAppSlug: defaultApp } : {}),
        });
        const normalized = normalizeGroup(created, {
          label,
          description: description.trim() || null,
          componentSets: created.componentSets,
        });
        setGroups((prev) =>
          [...prev, normalized].sort((a, b) => a.key.localeCompare(b.key)),
        );
        openDetail(normalized);
        notifySuccess(
          cloneSetKeys.length > 0
            ? 'Grupo de conjuntos de permisos clonado.'
            : 'Grupo de conjuntos de permisos creado.',
        );
      } catch (err) {
        const appError = fieldErrorFor(err, '/defaultAppSlug');
        if (appError) setDefaultAppError(appError);
        else notifyError(errorMessage(err, 'No se pudo crear.'));
      }
    });
  };

  const handleDelete = (group: PermissionSetGroupDto) => {
    if (
      !window.confirm(
        `¿Eliminar el grupo de conjuntos de permisos “${group.label}”? Esta acción no se puede deshacer.`,
      )
    ) {
      return;
    }
    runPending(async () => {
      try {
        await deletePermissionSetGroup(group.key);
        setGroups((prev) => prev.filter((g) => g.key !== group.key));
        goList();
        notifySuccess('Grupo de conjuntos de permisos eliminado.');
      } catch (err) {
        notifyError(errorMessage(err, 'No se pudo eliminar.'));
      }
    });
  };

  const fieldClass =
    'w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-muted/70 transition-[border-color,box-shadow] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60';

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
          {mode.kind === 'detail' || mode.kind === 'create' ? (
            <>
              <button
                type="button"
                onClick={() => goList()}
                className="hover:text-primary"
              >
                Grupos de conjuntos de permisos
              </button>
              <span className="mx-1.5">/</span>
              {mode.kind === 'create' ? (
                <span className="font-semibold text-text-main">
                  {mode.cloneFrom ? 'Clonar' : 'Nuevo'}
                </span>
              ) : detailPane.id === 'overview' ? (
                <span className="font-semibold text-text-main">
                  {mode.group.label}
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => detailNav.goOverview()}
                    className="hover:text-primary"
                  >
                    {mode.group.label}
                  </button>
                  <span className="mx-1.5">/</span>
                  <span className="font-semibold text-text-main">
                    {detailHeading?.crumb ?? mode.group.label}
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="font-semibold text-text-main">
              Grupos de conjuntos de permisos
            </span>
          )}
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-text-main">
              {mode.kind === 'create'
                ? mode.cloneFrom
                  ? 'Clonar grupo de conjuntos de permisos'
                  : 'Nuevo grupo de conjuntos de permisos'
                : mode.kind === 'detail'
                  ? (detailHeading?.title ?? mode.group.label)
                  : 'Grupos de conjuntos de permisos'}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-text-muted">
              {mode.kind === 'list'
                ? 'Empaquetá conjuntos de permisos y asigná el grupo a usuarios.'
                : mode.kind === 'create'
                  ? mode.cloneFrom
                    ? 'Se crea una copia con los mismos conjuntos de permisos componentes.'
                    : 'Definí Etiqueta, Nombre de API y una Descripción. Los conjuntos de permisos se agregan después.'
                  : (detailHeading?.subtitle ?? '')}
            </p>
          </div>
          {mode.kind === 'list' ? (
            <button
              type="button"
              onClick={openCreate}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity"
            >
              Nuevo
            </button>
          ) : mode.kind === 'create' ||
            (mode.kind === 'detail' && detailPane.id === 'overview') ? (
            <button
              type="button"
              onClick={() => goList()}
              className="rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main hover:bg-surface-alt transition-colors"
            >
              Volver al listado
            </button>
          ) : null}
        </div>
      </header>

      {mode.kind === 'list' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-[14rem] flex-1">
              <label
                htmlFor="psg-list-find"
                className="mb-1 block text-xs font-semibold text-text-main"
              >
                Buscar
              </label>
              <input
                id="psg-list-find"
                type="search"
                value={listFind}
                onChange={(e) => setListFind(e.target.value)}
                placeholder="Buscar grupo de conjuntos de permisos…"
                className="w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              />
            </div>
            <p className="text-[11px] text-text-muted">
              {filteredGroups.length} de {groups.length}
            </p>
          </div>

          {groups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
              <h2 className="text-sm font-semibold text-text-main">
                No hay grupos de conjuntos de permisos
              </h2>
              <p className="mx-auto mt-1 max-w-md text-xs text-text-muted">
                Creá uno para empaquetar conjuntos de permisos y asignarlos juntos.
              </p>
              <button
                type="button"
                onClick={openCreate}
                className="mt-4 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity"
              >
                Nuevo
              </button>
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-8 text-center text-xs text-text-muted">
              Ningún grupo coincide con “{listFind}”.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <caption className="sr-only">Grupos de conjuntos de permisos</caption>
                <thead>
                  <tr className="border-b border-border-subtle bg-surface-alt">
                    <th className="px-4 py-3 font-semibold text-text-main">
                      Nombre
                    </th>
                    <th className="px-4 py-3 font-semibold text-text-main">
                      Nombre de API
                    </th>
                    <th className="px-4 py-3 font-semibold text-text-main">
                      Componentes
                    </th>
                    <th className="px-4 py-3 font-semibold text-text-main">
                      Descripción
                    </th>
                    <th className="px-4 py-3 text-right font-semibold text-text-main">
                      Acciones
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredGroups.map((group) => (
                    <tr
                      key={group.id}
                      className="border-b border-border-subtle last:border-b-0"
                    >
                      <th scope="row" className="px-4 py-3 font-medium">
                        <button
                          type="button"
                          onClick={() => openDetail(group)}
                          className="text-primary hover:underline"
                        >
                          {group.label}
                        </button>
                      </th>
                      <td className="px-4 py-3 font-mono text-[11px] text-text-muted">
                        {group.key}
                      </td>
                      <td className="px-4 py-3 text-xs text-text-main">
                        {group.componentSets.length}
                      </td>
                      <td className="px-4 py-3 text-xs text-text-muted">
                        <span className="line-clamp-2">
                          {group.description || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => openClone(group)}
                          className="text-xs font-semibold text-primary hover:underline disabled:opacity-40"
                        >
                          Clonar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {mode.kind === 'create' ? (
        <section className="w-full rounded-xl border border-border-subtle bg-surface shadow-card">
          <div className="space-y-5 px-6 py-6 sm:px-8 sm:py-7">
            <div className="grid gap-5">
              <div>
                <label
                  htmlFor="psg-label"
                  className="mb-1.5 block text-xs font-semibold text-text-main"
                >
                  Etiqueta
                  <span className="text-status-danger"> *</span>
                </label>
                <input
                  id="psg-label"
                  value={label}
                  onChange={(e) => {
                    setLabel(e.target.value);
                    if (!keyTouched) setKey(slugifyKey(e.target.value));
                  }}
                  disabled={pending}
                  className={fieldClass}
                  placeholder="Sales Bundle"
                  autoFocus
                />
              </div>
              <div>
                <label
                  htmlFor="psg-key"
                  className="mb-1.5 block text-xs font-semibold text-text-main"
                >
                  Nombre de API
                  <span className="text-status-danger"> *</span>
                </label>
                <input
                  id="psg-key"
                  value={key}
                  onChange={(e) => {
                    setKeyTouched(true);
                    setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                  }}
                  disabled={pending}
                  className={`${fieldClass} font-mono text-[13px]`}
                  placeholder="sales_bundle"
                  autoComplete="off"
                />
                <p className="mt-1.5 text-[11px] leading-relaxed text-text-muted">
                  Identificador único: minúsculas, números, _ o - (máx. 40).
                </p>
              </div>
              <div>
                <label
                  htmlFor="psg-desc"
                  className="mb-1.5 block text-xs font-semibold text-text-main"
                >
                  Descripción
                </label>
                <textarea
                  id="psg-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={pending}
                  rows={4}
                  className={`${fieldClass} resize-y leading-relaxed`}
                  placeholder="Qué conjuntos de permisos agrupa y a quién está dirigido."
                />
              </div>
            </div>
            <DefaultAppSelect
              id="psg-default-app"
              value={defaultApp}
              onChange={setDefaultApp}
              disabled={pending}
              error={defaultAppError}
            />
            {mode.cloneFrom ? (
              <p className="text-[12px] text-text-muted">
                Se copiará{cloneSetKeys.length === 1 ? '' : 'n'} {cloneSetKeys.length}{' '}
                {cloneSetKeys.length === 1 ? 'conjunto' : 'conjuntos'} de permisos del grupo original.
              </p>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-6 py-4 sm:px-8">
            <button
              type="button"
              onClick={() => goList()}
              disabled={pending}
              className="rounded-lg border border-border-subtle bg-surface px-4 py-2 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleCreateSave}
              disabled={pending || !label.trim() || !key.trim()}
              className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors"
            >
              {pending ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
        </section>
      ) : null}

      {mode.kind === 'detail' ? (
        <PermissionSetGroupDetail
          group={mode.group}
          pending={pending}
          onPending={runPending}
          onGroupUpdated={(next) => {
            const normalized = normalizeGroup(next, mode.group);
            setGroups((prev) =>
              prev.map((g) => (g.key === normalized.key ? normalized : g)),
            );
            setMode({ kind: 'detail', group: normalized });
          }}
          onClone={() => openClone(mode.group)}
          onDelete={() => handleDelete(mode.group)}
          onError={(message) => {
            if (message) notifyError(message);
          }}
          onStatus={(message) => {
            if (message) notifySuccess(message);
          }}
          onNavContextChange={handleNavContextChange}
          pane={detailPane}
          onPaneChange={handleDetailPaneChange}
        />
      ) : null}
    </div>
  );
}
