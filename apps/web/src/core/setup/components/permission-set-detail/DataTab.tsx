'use client';

import React, { useMemo, useState } from 'react';
import { Lock, Search } from 'lucide-react';
import { grantsToFieldMatrix, grantsToMatrix } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { CellText, SetupSection, setupBtn, setupInput, setupTable, setupTh } from '../ui';
import {
  FIELD_LEVELS,
  LEVELS,
  PERM_HINT,
  PERM_LABEL,
  applyFieldLevel,
  applyFieldLevelToAll,
  applyObjectRow,
  fieldLevelOf,
  isOn,
  levelLabel,
  levelOfRow,
  missingDependencies,
  objectIsDirty,
  rowWithLevel,
  rowWithPermission,
  type AccessLevel,
  type FieldLevel,
} from './model';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction, type ObjectMatrixRow } from '../../permissions/grantsMatrix';

function joinNames(names: string[], last = 'y'): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ${last} ${names[names.length - 1]}`;
}

export interface DataTabProps {
  grants: ReadonlyArray<string>;
  /** The grants as saved, to dot the objects that changed. */
  baseGrants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  initialResource?: string;
  onSelectResource?: (resource: string) => void;
  onChange: (grants: string[]) => void;
}

/** «Datos»: an object list on the left; level, the six permissions and the fields of the chosen one. */
export function DataTab({
  grants,
  baseGrants,
  catalog,
  loading,
  failed,
  onRetry,
  initialResource,
  onSelectResource,
  onChange,
}: DataTabProps) {
  const [selected, setSelected] = useState<string | undefined>(initialResource);
  const [objectQuery, setObjectQuery] = useState('');
  const [fieldQuery, setFieldQuery] = useState('');
  const [note, setNote] = useState('');

  const rows = useMemo(
    () => (catalog ? grantsToMatrix(grants, catalog.objects) : []),
    [grants, catalog],
  );

  if (loading) return <p className="text-sm text-text-muted">Cargando los datos del sistema…</p>;
  if (failed || !catalog) {
    return (
      <div role="alert" className="space-y-3 rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger">
        <p>No se pudo cargar la lista de objetos. Sin ella no se pueden editar los datos.</p>
        <button type="button" className={setupBtn} onClick={onRetry}>
          Reintentar
        </button>
      </div>
    );
  }

  const fieldRows = grantsToFieldMatrix(grants, catalog.fields);
  const current = rows.find((r) => r.resource === selected) ?? rows[0];
  const q = objectQuery.trim().toLowerCase();
  const shown = rows.filter((r) => !q || r.label.toLowerCase().includes(q));

  const summaryOf = (row: ObjectMatrixRow) => {
    const own = fieldRows.filter((f) => f.resource === row.resource);
    if (own.length === 0) return 'Sin campos para ajustar';
    if (!row.canRead) return 'No ve ningún campo';
    const seen = own.filter((f) => f.canRead || f.canEdit).length;
    const edit = row.canEdit ? own.filter((f) => f.canEdit).length : 0;
    return `Ve ${seen} de ${own.length} campos · edita ${edit}`;
  };

  const fieldsNote = (changed: number, downgraded: number) => {
    if (downgraded > 0) {
      return ` ${plural(downgraded, 'campo pasó', 'campos pasaron')} de Editar a Ver.`;
    }
    if (changed > 0) {
      return ` ${plural(changed, 'campo se ajustó', 'campos se ajustaron')} al nuevo acceso.`;
    }
    return '';
  };

  const pick = (resource: string) => {
    setSelected(resource);
    setNote('');
    setFieldQuery('');
    onSelectResource?.(resource);
  };

  const commit = (row: ObjectMatrixRow, next: ObjectMatrixRow) => {
    const out = applyObjectRow(grants, catalog, row.resource, next);
    onChange(out.grants);
    return out;
  };

  const chooseLevel = (row: ObjectMatrixRow, level: AccessLevel) => {
    const next = rowWithLevel(row, level);
    const out = commit(row, next);
    const names = OBJECT_MATRIX_ACTIONS.filter((a) => isOn(next, a)).map((a) => PERM_LABEL[a]);
    setNote(
      `Elegiste «${levelLabel(level)}»: ${
        names.length > 0 ? `se marcaron ${joinNames(names)}.` : 'se desmarcaron todos los permisos.'
      }${fieldsNote(out.fieldsChanged, out.fieldsDowngraded)}`,
    );
  };

  const togglePerm = (row: ObjectMatrixRow, action: ObjectMatrixAction, on: boolean) => {
    const { row: next, removed } = rowWithPermission(row, action, on);
    const out = commit(row, next);
    const level = levelOfRow(next);
    setNote(
      `${
        level === 'custom'
          ? 'El nivel ahora es «Personalizado» porque cambiaste un permiso a mano.'
          : `Los permisos coinciden con el nivel «${levelLabel(level)}».`
      }${
        removed.length > 0
          ? ` También se quitó ${joinNames(removed.map((a) => PERM_LABEL[a]))} porque dependía de «${PERM_LABEL[action]}».`
          : ''
      }${fieldsNote(out.fieldsChanged, out.fieldsDowngraded)}`,
    );
  };

  const renderDetail = (row: ObjectMatrixRow) => {
    const level = levelOfRow(row);
    const own = fieldRows.filter((f) => f.resource === row.resource);
    const lockedOf = (apiName: string) =>
      catalog.fields.find((f) => f.resource === row.resource && f.fieldApiName === apiName)?.lockedReason;
    const fq = fieldQuery.trim().toLowerCase();
    const visibleFields = own.filter((f) => !fq || f.fieldLabel.toLowerCase().includes(fq));
    const seen = own.filter((f) => f.canRead || f.canEdit).length;

    const applyAll = (value: FieldLevel) => {
      const targets = visibleFields.filter((f) => !lockedOf(f.fieldApiName));
      onChange(
        applyFieldLevelToAll(
          grants,
          catalog,
          row.resource,
          value,
          fq ? targets.map((f) => f.fieldApiName) : undefined,
          own.filter((f) => lockedOf(f.fieldApiName)).map((f) => f.fieldApiName),
        ),
      );
      const label = FIELD_LEVELS.find((l) => l.id === value)?.label ?? value;
      setNote(
        `Aplicaste «${label}» a ${plural(targets.length, 'campo', 'campos')}${
          fq ? ' (los que coinciden con la búsqueda)' : ''
        }. Los campos con candado no cambian.`,
      );
    };

    return (
      <div className="space-y-5">
        <h3 className="text-base font-semibold text-text-main">{row.label}</h3>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-text-main">Nivel de acceso</legend>
          <div
            role="group"
            aria-label={`Nivel de acceso a ${row.label}`}
            className="flex flex-wrap gap-1 rounded-lg border border-border-subtle bg-surface-alt p-1"
          >
            {LEVELS.map((l) => (
              <button
                key={l.id}
                type="button"
                aria-pressed={level === l.id}
                onClick={() => chooseLevel(row, l.id)}
                className="min-h-11 rounded-md px-3 text-sm font-semibold text-text-muted transition-colors hover:text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:text-primary aria-pressed:shadow-sm sm:min-h-9"
              >
                {l.label}
              </button>
            ))}
            <button
              type="button"
              disabled
              aria-pressed={level === 'custom'}
              className="min-h-11 rounded-md px-3 text-sm font-semibold text-text-muted disabled:cursor-default aria-pressed:bg-surface aria-pressed:text-primary aria-pressed:shadow-sm sm:min-h-9"
            >
              Personalizado
            </button>
          </div>
          <p className="text-sm text-text-muted">
            Al elegir un nivel se marcan los permisos de abajo. Si después cambiás uno a mano, el nivel pasa a «Personalizado».
          </p>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-text-main">Permisos del objeto</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {OBJECT_MATRIX_ACTIONS.map((action) => {
              const missing = missingDependencies(row, action);
              const blocked = missing.length > 0 && !isOn(row, action);
              const hintId = `perm-${row.resource}-${action}-hint`;
              return (
                <label
                  key={action}
                  className={`flex items-start gap-3 rounded-lg border border-border-subtle p-3 ${
                    blocked ? 'bg-surface-alt opacity-80' : 'bg-surface'
                  }`}
                >
                  <input
                    type="checkbox"
                    aria-label={PERM_LABEL[action]}
                    aria-describedby={hintId}
                    checked={isOn(row, action)}
                    disabled={blocked}
                    onChange={(e) => togglePerm(row, action, e.target.checked)}
                    className="mt-1 size-4 accent-primary"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text-main">{PERM_LABEL[action]}</span>
                    <span id={hintId} className="block text-sm text-text-muted">
                      {blocked
                        ? `Primero activá «${missing.map((d) => PERM_LABEL[d]).join('» y «')}».`
                        : PERM_HINT[action]}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <p role="status" className="min-h-5 text-sm text-text-muted">
          {note}
        </p>

        <div className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-base font-semibold text-text-main">Campos de {row.label}</h4>
            <span className="text-sm text-text-muted">
              {row.canRead && own.length > 0 ? `${seen} de ${own.length} visibles` : ''}
            </span>
          </div>
          {own.length === 0 ? (
            <p className="text-sm text-text-muted">Este objeto no tiene campos activos en el catálogo.</p>
          ) : !row.canRead ? (
            <div className="rounded-lg border border-dashed border-border-subtle p-4 text-sm text-text-muted">
              <p className="font-semibold text-text-main">Sin permiso para Ver</p>
              <p>Sin ese permiso no hay campos que ajustar. Activá «Ver» arriba para elegirlos uno por uno.</p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative min-w-48 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
                  <label className="sr-only" htmlFor="ps-field-search">
                    Buscar un campo
                  </label>
                  <input
                    id="ps-field-search"
                    type="search"
                    autoComplete="off"
                    placeholder="Buscar un campo"
                    value={fieldQuery}
                    onChange={(e) => setFieldQuery(e.target.value)}
                    className={`${setupInput} pl-9`}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span id="ps-apply-all" className="text-sm font-semibold text-text-main">
                    Aplicar a todos los campos
                  </span>
                  <div role="group" aria-labelledby="ps-apply-all" className="flex gap-1">
                    {FIELD_LEVELS.map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        className={setupBtn}
                        disabled={l.id === 'edit' && !row.canEdit}
                        onClick={() => applyAll(l.id)}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className={`${setupTable} min-w-[28rem]`}>
                  <colgroup>
                    <col />
                    {FIELD_LEVELS.map((l) => (
                      <col key={l.id} className="w-[6.5rem]" />
                    ))}
                  </colgroup>
                  <thead>
                    <tr className="border-b border-border-subtle">
                      <th scope="col" className={`${setupTh} pl-0`}>Campo</th>
                      {FIELD_LEVELS.map((l) => (
                        <th key={l.id} scope="col" className={`${setupTh} !text-center`}>
                          {l.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleFields.map((f) => {
                      const reason = lockedOf(f.fieldApiName);
                      const value = fieldLevelOf(f);
                      return (
                        <tr key={f.fieldApiName} className="border-b border-border-subtle last:border-0">
                          <td className="min-w-0 py-2 pr-3 text-left">
                            <CellText text={f.fieldLabel} className="font-semibold text-text-main" />
                            {reason ? (
                              <span className="flex items-center gap-1 text-xs text-text-muted">
                                <Lock className="size-3" aria-hidden="true" />
                                {reason}
                              </span>
                            ) : null}
                          </td>
                          {FIELD_LEVELS.map((l) => {
                            const blockedByObject = l.id === 'edit' && !row.canEdit;
                            return (
                              <td key={l.id} className="px-3 py-2 text-center">
                                <input
                                  type="radio"
                                  name={`field-${row.resource}-${f.fieldApiName}`}
                                  aria-label={`${row.label} · ${f.fieldLabel}: ${l.label.toLowerCase()}`}
                                  checked={value === l.id}
                                  disabled={Boolean(reason) || blockedByObject}
                                  title={blockedByObject && !reason ? 'Necesita el permiso Editar del objeto' : undefined}
                                  onChange={() => {
                                    onChange(applyFieldLevel(grants, catalog, row.resource, f.fieldApiName, l.id));
                                    setNote('');
                                  }}
                                  className="size-4 accent-primary"
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {visibleFields.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-3 text-text-muted">
                          Ningún campo coincide con «{fieldQuery}».{' '}
                          <button type="button" className="font-semibold text-primary underline" onClick={() => setFieldQuery('')}>
                            Limpiar búsqueda
                          </button>
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
              {row.canEdit ? null : (
                <p className="text-sm text-text-muted">
                  «Editar» está bloqueado porque el objeto no tiene el permiso Editar.
                </p>
              )}
              {own.some((f) => lockedOf(f.fieldApiName)) ? (
                <p className="text-sm text-text-muted">Los campos con candado los maneja el sistema y no se pueden cambiar.</p>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <SetupSection
      id="datos-del-conjunto-objetos"
      title="Qué datos puede usar"
      hint="Elegí un objeto, definí su nivel y, si hace falta, afiná campo por campo. Se guarda con la barra de abajo."
    >
      <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="min-w-0 space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
            <label className="sr-only" htmlFor="ps-object-search">
              Buscar un objeto
            </label>
            <input
              id="ps-object-search"
              type="search"
              autoComplete="off"
              placeholder="Buscar un objeto"
              value={objectQuery}
              onChange={(e) => setObjectQuery(e.target.value)}
              className={`${setupInput} pl-9`}
            />
          </div>
          {shown.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border-subtle p-4 text-sm text-text-muted">
              <p className="font-semibold text-text-main">No hay objetos con ese nombre</p>
              <p>Probá con otra palabra.</p>
            </div>
          ) : (
            <ul aria-label="Objetos" className="space-y-1">
              {shown.map((row) => {
                const dirty = objectIsDirty(baseGrants, grants, catalog, row.resource);
                const level = levelOfRow(row);
                return (
                  <li key={row.resource}>
                    <button
                      type="button"
                      aria-pressed={current?.resource === row.resource}
                      onClick={() => pick(row.resource)}
                      className="flex w-full flex-col gap-1 rounded-lg border border-border-subtle bg-surface p-3 text-left transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-primary-soft"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-sm font-semibold text-text-main">
                          {row.label}
                          {dirty ? (
                            <>
                              <span aria-hidden="true" className="size-2 rounded-full bg-status-warning" />
                              <span className="sr-only"> (con cambios sin guardar)</span>
                            </>
                          ) : null}
                        </span>
                        <span className="rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
                          {levelLabel(level)}
                        </span>
                      </span>
                      <span className="text-sm text-text-muted">{summaryOf(row)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="min-w-0">{current ? renderDetail(current) : null}</div>
      </div>
    </SetupSection>
  );
}
