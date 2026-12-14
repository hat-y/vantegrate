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
import {
  createPermissionSet,
  deletePermissionSet,
} from '../permissions/client';
import { withoutPlatformGrants } from '../permissions/platformGrants';
import type { PermissionSetDto, SetupApiError } from '../permissions/types';

export interface PermissionSetsPageProps {
  initialSets: PermissionSetDto[];
  initialError?: SetupApiError | null;
  startCreate?: boolean;
  initialKey?: string | null;
  /** @deprecated Prefer URL `pane` / `resource` / `tabId`; kept for SSR first paint. */
  initialPane?: DetailPane;
}

type Mode =
  | { kind: 'list' }
  | { kind: 'create'; cloneFrom?: PermissionSetDto }
  | { kind: 'detail'; set: PermissionSetDto };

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
  existing: ReadonlyArray<PermissionSetDto>,
): string {
  let candidate = `${base}_clone`.slice(0, 40);
  let n = 2;
  const keys = new Set(existing.map((s) => s.key));
  while (keys.has(candidate)) {
    const suffix = `_clone${n}`;
    candidate = `${base.slice(0, Math.max(1, 40 - suffix.length))}${suffix}`;
    n += 1;
  }
  return candidate;
}

function matchesFind(set: PermissionSetDto, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    set.label.toLowerCase().includes(q) ||
    set.key.toLowerCase().includes(q) ||
    (set.description ?? '').toLowerCase().includes(q)
  );
}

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
    if (startCreate) return { kind: 'create' };
    if (initialKey) {
      const found = initialSets.find((s) => s.key === initialKey);
      if (found) return { kind: 'detail', set: found };
    }
    return { kind: 'list' };
  });
  const [pending, startTransition] = useTransition();
  const [listFind, setListFind] = useState('');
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

  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [description, setDescription] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [cloneGrants, setCloneGrants] = useState<string[]>([]);

  const filteredSets = useMemo(
    () => sets.filter((s) => matchesFind(s, listFind)),
    [sets, listFind],
  );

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

  const openCreate = () => {
    setLabel('');
    setKey('');
    setDescription('');
    setKeyTouched(false);
    setCloneGrants([]);
    setMode({ kind: 'create' });
    router.push('/setup/administracion/permission-sets?new=1');
  };

  const openClone = (source: PermissionSetDto) => {
    setLabel(`Copia de ${source.label}`);
    setKey(uniqueCloneKey(source.key, sets));
    setDescription(source.description ?? '');
    setKeyTouched(true);
    // A copy never carries a platform-only grant: the API would refuse the whole copy (S26).
    setCloneGrants(withoutPlatformGrants(source.grants));
    setMode({ kind: 'create', cloneFrom: source });
    router.push('/setup/administracion/permission-sets?new=1');
  };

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

  const handleCreateSave = () => {
    runPending(async () => {
      try {
        const created = await createPermissionSet({
          key,
          label,
          description: description.trim() || undefined,
          grants: cloneGrants,
        });
        const normalized = normalizeSet(created, {
          grants: cloneGrants,
          description: description.trim() || null,
          label,
        });
        setSets((prev) =>
          [...prev, normalized].sort((a, b) => a.key.localeCompare(b.key)),
        );
        openDetail(normalized);
        notifySuccess(
          cloneGrants.length > 0
            ? 'Conjunto de permisos clonado.'
            : 'Conjunto de permisos creado.',
        );
      } catch (err) {
        notifyError(errorMessage(err, 'No se pudo crear.'));
      }
    });
  };

  const handleDelete = (set: PermissionSetDto) => {
    if (
      !window.confirm(
        `¿Eliminar el conjunto de permisos “${set.label}”? Esta acción no se puede deshacer.`,
      )
    ) {
      return;
    }
    runPending(async () => {
      try {
        await deletePermissionSet(set.key);
        setSets((prev) => prev.filter((s) => s.key !== set.key));
        if (mode.kind === 'detail' && mode.set.key === set.key) {
          goList();
        }
        notifySuccess('Conjunto de permisos eliminado.');
      } catch (err) {
        notifyError(errorMessage(err, 'No se pudo eliminar.'));
      }
    });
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
          {mode.kind === 'detail' || mode.kind === 'create' ? (
            <>
              <button
                type="button"
                onClick={() => goList()}
                className="hover:text-primary"
              >
                Conjuntos de permisos
              </button>
              <span className="mx-1.5">/</span>
              {mode.kind === 'create' ? (
                <span className="font-semibold text-text-main">
                  {mode.cloneFrom ? 'Clonar' : 'Nuevo'}
                </span>
              ) : detailNav.pane.id === 'overview' ? (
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
              {mode.kind === 'create'
                ? mode.cloneFrom
                  ? 'Clonar conjunto de permisos'
                  : 'Nuevo conjunto de permisos'
                : mode.kind === 'detail'
                  ? (detailHeading?.title ?? mode.set.label)
                  : 'Conjuntos de permisos'}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-text-muted">
              {mode.kind === 'list'
                ? 'Abrí un conjunto de permisos para configurar objetos o administrar asignaciones.'
                : mode.kind === 'create'
                  ? mode.cloneFrom
                    ? 'Se crea una copia; ajustá Etiqueta y Nombre de API si hace falta.'
                    : 'Definí Etiqueta, Nombre de API y una descripción clara.'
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
            (mode.kind === 'detail' && detailNav.pane.id === 'overview') ? (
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
        <PermissionSetListView
          sets={filteredSets}
          totalCount={sets.length}
          findQuery={listFind}
          onFindChange={setListFind}
          onOpen={openDetail}
          onClone={openClone}
          onDelete={handleDelete}
          onCreate={openCreate}
          pending={pending}
        />
      ) : null}

      {mode.kind === 'create' ? (
        <CreatePermissionSetForm
          label={label}
          apiName={key}
          description={description}
          keyTouched={keyTouched}
          pending={pending}
          isClone={Boolean(mode.cloneFrom)}
          onLabelChange={(next) => {
            setLabel(next);
            if (!keyTouched) setKey(slugifyKey(next));
          }}
          onApiNameChange={(next) => {
            setKeyTouched(true);
            setKey(next.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
          }}
          onDescriptionChange={setDescription}
          onCancel={() => goList()}
          onSave={handleCreateSave}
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
          onDelete={() => handleDelete(mode.set)}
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
    </div>
  );
}

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as SetupApiError).message);
  }
  return fallback;
}

function PermissionSetListView({
  sets,
  totalCount,
  findQuery,
  onFindChange,
  onOpen,
  onClone,
  onDelete,
  onCreate,
  pending,
}: {
  sets: PermissionSetDto[];
  totalCount: number;
  findQuery: string;
  onFindChange: (value: string) => void;
  onOpen: (set: PermissionSetDto) => void;
  onClone: (set: PermissionSetDto) => void;
  onDelete: (set: PermissionSetDto) => void;
  onCreate: () => void;
  pending: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-[14rem] flex-1">
          <label
            htmlFor="ps-list-find"
            className="mb-1 block text-xs font-semibold text-text-main"
          >
            Buscar
          </label>
          <input
            id="ps-list-find"
            type="search"
            value={findQuery}
            onChange={(e) => onFindChange(e.target.value)}
            placeholder="Buscar conjunto de permisos…"
            className="w-full rounded-lg border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
          />
        </div>
        <p className="text-[11px] text-text-muted">
          {sets.length} de {totalCount}
        </p>
      </div>

      {totalCount === 0 ? (
        <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
          <h2 className="text-sm font-semibold text-text-main">
            No hay conjuntos de permisos
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-text-muted">
            Creá uno con Etiqueta, Nombre de API y Descripción.
          </p>
          <button
            type="button"
            onClick={onCreate}
            className="mt-4 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity"
          >
            Nuevo
          </button>
        </div>
      ) : sets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-8 text-center text-xs text-text-muted">
          Ningún conjunto de permisos coincide con “{findQuery}”.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <caption className="sr-only">Conjuntos de permisos</caption>
            <thead>
              <tr className="border-b border-border-subtle bg-surface-alt">
                <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                  Nombre
                </th>
                <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                  Nombre de API
                </th>
                <th scope="col" className="px-4 py-3 font-semibold text-text-main">
                  Descripción
                </th>
                <th
                  scope="col"
                  className="px-4 py-3 text-right font-semibold text-text-main"
                >
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody>
              {sets.map((set) => (
                <tr
                  key={set.id}
                  className="border-b border-border-subtle last:border-b-0"
                >
                  <th scope="row" className="px-4 py-3 font-medium">
                    <button
                      type="button"
                      onClick={() => onOpen(set)}
                      className="text-primary hover:underline"
                    >
                      {set.label}
                    </button>
                  </th>
                  <td className="px-4 py-3 font-mono text-[11px] text-text-muted">
                    {set.key}
                  </td>
                  <td className="px-4 py-3 text-xs text-text-muted">
                    <span className="line-clamp-2">
                      {set.description || '—'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onClone(set)}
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
  );
}

function CreatePermissionSetForm({
  label,
  apiName,
  description,
  pending,
  isClone,
  onLabelChange,
  onApiNameChange,
  onDescriptionChange,
  onCancel,
  onSave,
}: {
  label: string;
  apiName: string;
  description: string;
  keyTouched: boolean;
  pending: boolean;
  isClone: boolean;
  onLabelChange: (value: string) => void;
  onApiNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const fieldClass =
    'w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-muted/70 transition-[border-color,box-shadow] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60';

  return (
    <section className="w-full rounded-xl border border-border-subtle bg-surface shadow-card">
      <div className="space-y-5 px-6 py-6 sm:px-8 sm:py-7">
        <div className="grid gap-5">
          <div>
            <label
              htmlFor="ps-label"
              className="mb-1.5 block text-xs font-semibold text-text-main"
            >
              Etiqueta
              <span className="text-status-danger"> *</span>
            </label>
            <input
              id="ps-label"
              value={label}
              onChange={(e) => onLabelChange(e.target.value)}
              disabled={pending}
              className={fieldClass}
              placeholder="Sales Agents"
              autoFocus
            />
          </div>
          <div>
            <label
              htmlFor="ps-key"
              className="mb-1.5 block text-xs font-semibold text-text-main"
            >
              Nombre de API
              <span className="text-status-danger"> *</span>
            </label>
            <input
              id="ps-key"
              value={apiName}
              onChange={(e) => onApiNameChange(e.target.value)}
              disabled={pending}
              className={`${fieldClass} font-mono text-[13px]`}
              placeholder="Sales_Agents"
              autoComplete="off"
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-text-muted">
              Identificador único: minúsculas, números, _ o - (máx. 40).
            </p>
          </div>
          <div>
            <label
              htmlFor="ps-desc"
              className="mb-1.5 block text-xs font-semibold text-text-main"
            >
              Descripción
            </label>
            <textarea
              id="ps-desc"
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              disabled={pending}
              rows={4}
              className={`${fieldClass} resize-y leading-relaxed`}
              placeholder="Qué permite este conjunto de permisos y a quién está dirigido."
            />
          </div>
        </div>
        {isClone ? (
          <p className="text-[12px] text-text-muted">
            Se copiarán Permisos de objeto y de campo del conjunto de permisos original.
          </p>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-6 py-4 sm:px-8">
        <button
          type="button"
          onClick={onCancel}
          disabled={pending}
          className="rounded-lg border border-border-subtle bg-surface px-4 py-2 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:opacity-40 transition-colors"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={pending || !label.trim() || !apiName.trim()}
          className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors"
        >
          {pending ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </section>
  );
}
