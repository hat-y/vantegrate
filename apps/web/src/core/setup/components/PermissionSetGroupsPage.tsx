'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  PermissionSetGroupDetail,
  groupDetailPaneSearchParams,
  type GroupDetailPane,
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
import {
  CellText,
  SetupField,
  SetupPageHeader,
  plainDescription,
  setupBtn,
  setupBtnPrimary,
  setupCol,
  setupStack,
  setupInput,
  setupTable,
  setupTd,
  setupTdActions,
  setupTdName,
  setupTdNum,
  setupTh,
  setupThNum,
} from './ui';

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
    peopleAssigned: raw.peopleAssigned ?? fallback?.peopleAssigned,
  };
}

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as SetupApiError).message);
  }
  return fallback;
}

const LIST_HREF = '/setup/administracion/permission-set-groups';
const BASE_CRUMBS = [{ label: 'Configuración', href: '/setup' }, { label: 'Personas y acceso' }];

/**
 * Setup → Personas y acceso → Grupos de conjuntos.
 *
 * List (search, clone, delete with a confirmation) → Nuevo / Clonar → the group's own screen.
 */
export function PermissionSetGroupsPage({
  initialGroups,
  initialError = null,
  startCreate = false,
  initialKey = null,
}: PermissionSetGroupsPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [groups, setGroups] = useState(initialGroups);
  const [mode, setMode] = useState<Mode>(() => {
    if (startCreate) return { kind: 'create' };
    if (initialKey) {
      const found = initialGroups.find((item) => item.key === initialKey);
      if (found) return { kind: 'detail', group: found };
    }
    return { kind: 'list' };
  });
  const [saving, setSaving] = useState(false);
  const [listFind, setListFind] = useState('');
  const [deleting, setDeleting] = useState<PermissionSetGroupDto | null>(null);

  // The crumb «Grupos de conjuntos» is a link: when the URL loses its `key`, the list is back.
  const urlKey = searchParams.get('key');
  const [seenUrlKey, setSeenUrlKey] = useState(urlKey);
  if (seenUrlKey !== urlKey) {
    setSeenUrlKey(urlKey);
    if (!urlKey && mode.kind === 'detail') setMode({ kind: 'list' });
  }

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
    () => groups.filter((item) => matchesFind(item, listFind)),
    [groups, listFind],
  );

  const goList = () => {
    setMode({ kind: 'list' });
    router.push(LIST_HREF, { scroll: false });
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
    router.push(`${LIST_HREF}?new=1`, { scroll: false });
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
    router.push(`${LIST_HREF}?new=1`, { scroll: false });
  };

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

  const handleCreateSave = async () => {
    if (saving) return;
    setDefaultAppError(null);
    setSaving(true);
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
      setGroups((prev) => [...prev, normalized].sort((a, b) => a.key.localeCompare(b.key)));
      openDetail(normalized);
      toast({
        title:
          cloneSetKeys.length > 0
            ? `Clonaste el grupo «${normalized.label}».`
            : `Creaste el grupo «${normalized.label}».`,
        type: 'success',
      });
    } catch (err) {
      const appError = fieldErrorFor(err, '/defaultAppSlug');
      if (appError) setDefaultAppError(appError);
      else toast({ title: errorMessage(err, 'No se pudo crear el grupo.'), type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    try {
      await deletePermissionSetGroup(target.key);
    } catch (err) {
      toast({ title: errorMessage(err, `No se pudo eliminar «${target.label}».`), type: 'error' });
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
          <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-56 flex-1 sm:max-w-md">
                <label htmlFor="psg-list-find" className="mb-1 block text-sm font-semibold text-text-main">
                  Buscar
                </label>
                <input
                  id="psg-list-find"
                  type="search"
                  value={listFind}
                  onChange={(e) => setListFind(e.target.value)}
                  placeholder="Nombre o descripción"
                  className={setupInput}
                />
              </div>
              <p className="text-sm text-text-muted" role="status">
                {filteredGroups.length} de {groups.length}
              </p>
            </div>

            {groups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-10 text-center">
                <h2 className="text-sm font-semibold text-text-main">Todavía no hay grupos</h2>
                <p className="mx-auto mt-1 max-w-md text-sm text-text-muted">
                  Creá uno para dar varios conjuntos de permisos juntos a un equipo.
                </p>
                <button type="button" onClick={openCreate} className={`${setupBtnPrimary} mt-4`}>
                  Nuevo grupo
                </button>
              </div>
            ) : filteredGroups.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-6 py-8 text-center text-sm text-text-muted">
                Ningún grupo coincide con “{listFind}”.
              </div>
            ) : (
              <div className="relative overflow-x-auto rounded-xl border border-border-subtle bg-surface">
                <table className={`${setupTable} ${setupStack.table} md:min-w-[48rem]`}>
                  <caption className="sr-only">Grupos de conjuntos</caption>
                  <colgroup className={setupStack.wide}>
                    <col />
                    <col className={setupCol.desc} />
                    <col className={setupCol.number} />
                    <col className={setupCol.number} />
                    <col className={setupCol.actions2} />
                  </colgroup>
                  <thead className={setupStack.wide}>
                    <tr className="border-b border-border-subtle">
                      <th scope="col" className={setupTh}>Nombre</th>
                      <th scope="col" className={setupTh}>Para qué sirve</th>
                      <th scope="col" className={setupThNum}>Conjuntos</th>
                      <th scope="col" className={setupThNum}>Personas</th>
                      <th scope="col" className={setupThNum}>
                        <span className="sr-only">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className={setupStack.body}>
                    {filteredGroups.map((group) => (
                      <tr key={group.id} className={`border-b border-border-subtle last:border-b-0 max-md:px-4 ${setupStack.row}`}>
                        <th scope="row" className={`${setupTdName} ${setupStack.cell}`}>
                          <button
                            type="button"
                            onClick={() => openDetail(group)}
                            title={group.label}
                            className="block max-w-full text-left text-primary hover:underline"
                          >
                            <span className="line-clamp-2 break-words">{group.label}</span>
                          </button>
                        </th>
                        <td className={`${setupTd} ${setupStack.cell}`}>
                          {plainDescription(group.description) ? (
                            <CellText text={plainDescription(group.description) ?? ''} lines={2} />
                          ) : (
                            '—'
                          )}
                        </td>
                        <td data-label="Conjuntos:" className={`${setupTdNum} ${setupStack.cell}`}>{group.componentSets.length}</td>
                        <td data-label="Personas:" className={`${setupTdNum} ${setupStack.cell}`}>{group.peopleAssigned ?? '—'}</td>
                        <td className={`${setupTdActions} ${setupStack.cell} max-md:pt-3`}>
                          <span className="inline-flex gap-2">
                            <button type="button" onClick={() => openClone(group)} className={setupBtn}>
                              Clonar
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleting(group)}
                              className={`${setupBtn} text-status-danger`}
                              aria-label={`Eliminar «${group.label}»`}
                            >
                              Eliminar
                            </button>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}

      {mode.kind === 'create' ? (
        <>
          <SetupPageHeader
            crumbs={[
              ...BASE_CRUMBS,
              { label: 'Grupos de conjuntos', href: LIST_HREF },
              { label: mode.cloneFrom ? 'Clonar' : 'Nuevo' },
            ]}
            title={mode.cloneFrom ? 'Clonar grupo' : 'Nuevo grupo'}
            description={
              mode.cloneFrom
                ? 'Se crea una copia con los mismos conjuntos. No se copian las personas.'
                : 'Ponele nombre ahora; los conjuntos y las excepciones se agregan después.'
            }
          />
          <section className="max-w-2xl space-y-4 rounded-xl border border-border-subtle bg-surface p-5">
            <SetupField id="psg-label" label="Etiqueta">
              {(aria) => (
                <input
                  {...aria}
                  value={label}
                  onChange={(e) => {
                    setLabel(e.target.value);
                    if (!keyTouched) setKey(slugifyKey(e.target.value));
                  }}
                  disabled={saving}
                  className={setupInput}
                  placeholder="Equipo de ventas"
                  autoFocus
                />
              )}
            </SetupField>
            <SetupField
              id="psg-key"
              label="Nombre de API"
              hint="Identificador único: minúsculas, números, _ o - (máx. 40)."
            >
              {(aria) => (
                <input
                  {...aria}
                  value={key}
                  onChange={(e) => {
                    setKeyTouched(true);
                    setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                  }}
                  disabled={saving}
                  className={`${setupInput} font-mono`}
                  placeholder="equipo_de_ventas"
                  autoComplete="off"
                />
              )}
            </SetupField>
            <SetupField id="psg-desc" label="Descripción">
              {(aria) => (
                <textarea
                  {...aria}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={saving}
                  rows={3}
                  className={`${setupInput} min-h-20 resize-y`}
                  placeholder="Qué conjuntos agrupa y a quién está dirigido."
                />
              )}
            </SetupField>
            <DefaultAppSelect
              id="psg-default-app"
              value={defaultApp}
              onChange={setDefaultApp}
              disabled={saving}
              error={defaultAppError}
            />
            {mode.cloneFrom ? (
              <p className="text-sm text-text-muted">
                Se copiará{cloneSetKeys.length === 1 ? '' : 'n'} {cloneSetKeys.length}{' '}
                {cloneSetKeys.length === 1 ? 'conjunto' : 'conjuntos'} del grupo original.
              </p>
            ) : null}
            <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-4">
              <button type="button" onClick={goList} disabled={saving} className={setupBtn}>
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSave()}
                disabled={saving || !label.trim() || !key.trim()}
                className={setupBtnPrimary}
              >
                {saving ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </section>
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
          onClone={() => openClone(mode.group)}
          onDelete={() => setDeleting(mode.group)}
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
