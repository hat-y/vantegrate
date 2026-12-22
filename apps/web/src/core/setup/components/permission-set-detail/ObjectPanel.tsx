'use client';

import React, { useState } from 'react';
import { Lock as LockIcon, X } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { grantsToFieldMatrix, type ObjectMatrixRow } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { plural } from '../permission-sets/permissionSetMeta';
import { CellText, SetupSearch, setupBtn, setupIconBtn } from '../ui';
import { Lock } from './presentation/PanelSection';
import {
  FIELD_LEVELS,
  LEVELS,
  applyFieldLevel,
  applyFieldLevelToAll,
  fieldLevelOf,
  levelOfRow,
  type AccessLevel,
  type FieldLevel,
} from './model';

type FieldRow = ReturnType<typeof grantsToFieldMatrix>[number];

/** The level of one data object and, field by field, what the person sees of it. */
export function ObjectPanel({
  row,
  grants,
  catalog,
  locked,
  onLevel,
  onFields,
  onClose,
}: {
  row: ObjectMatrixRow;
  grants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog;
  locked: boolean;
  onLevel: (level: AccessLevel) => void;
  onFields: (grants: string[], note: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const level = levelOfRow(row);
  const fields = catalog.fields.filter((f) => f.resource === row.resource);
  const own = grantsToFieldMatrix(grants, fields);
  const lockedOf = (apiName: string) => fields.find((f) => f.fieldApiName === apiName)?.lockedReason;
  const q = query.trim().toLowerCase();
  const visible = own.filter((f) => !q || f.fieldLabel.toLowerCase().includes(q));

  const applyAll = (value: FieldLevel) => {
    const targets = visible.filter((f) => !lockedOf(f.fieldApiName));
    const label = FIELD_LEVELS.find((l) => l.id === value)?.label ?? value;
    onFields(
      applyFieldLevelToAll(
        grants,
        catalog,
        row.resource,
        value,
        q ? targets.map((f) => f.fieldApiName) : undefined,
        own.filter((f) => lockedOf(f.fieldApiName)).map((f) => f.fieldApiName),
      ),
      `Aplicaste «${label}» a ${plural(targets.length, 'campo', 'campos')}${
        q ? ' (los que coinciden con la búsqueda)' : ''
      }. Los campos con candado no cambian.`,
    );
  };

  const columns: DataTableColumn<FieldRow>[] = [
    {
      key: 'field',
      header: 'Campo',
      minWidth: 120,
      cell: (f) => {
        const reason = lockedOf(f.fieldApiName);
        return (
          <>
            <CellText text={f.fieldLabel} className="font-semibold text-text-main" />
            {reason ? (
              <span className="flex items-center gap-1 whitespace-normal text-xs text-text-muted">
                <LockIcon className="size-3 shrink-0" aria-hidden="true" />
                {reason}
              </span>
            ) : null}
          </>
        );
      },
    },
    ...FIELD_LEVELS.map((option): DataTableColumn<FieldRow> => ({
      key: option.id,
      header: option.label,
      width: 64,
      headerClassName: '!px-0 !text-center !tracking-normal',
      cellClassName: '!px-0 !text-center',
      cell: (f) => {
        const reason = lockedOf(f.fieldApiName);
        const blocked = option.id === 'edit' && !row.canEdit;
        return (
          <label className="inline-grid size-11 place-items-center sm:size-6">
            <input
              type="radio"
              name={`field-${row.resource}-${f.fieldApiName}`}
              aria-label={`${row.label} · ${f.fieldLabel}: ${option.label.toLowerCase()}`}
              checked={fieldLevelOf(f) === option.id}
              disabled={locked || Boolean(reason) || blocked}
              title={blocked && !reason ? 'Primero marcá Editar' : undefined}
              onChange={() => onFields(applyFieldLevel(grants, catalog, row.resource, f.fieldApiName, option.id), '')}
              className="size-4 accent-primary"
            />
          </label>
        );
      },
    })),
  ];

  return (
    <section aria-label={`${row.label}: nivel y campos`} className="space-y-4 border-t border-border-subtle bg-surface-alt px-4 py-4 sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-text-main">{row.label}</h3>
        <button type="button" className={setupIconBtn} aria-label={`Cerrar ${row.label}`} onClick={onClose}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <Lock locked={locked}>
        <div role="group" aria-label={`Nivel de acceso a ${row.label}`} className="flex flex-wrap items-center gap-2">
          {LEVELS.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={level === l.id}
              onClick={() => onLevel(l.id)}
              className={`${setupBtn} aria-pressed:border-primary aria-pressed:text-primary`}
            >
              {l.label}
            </button>
          ))}
          {level === 'custom' ? <span className="text-sm text-text-muted">Ahora está personalizado.</span> : null}
        </div>
      </Lock>
      {own.length === 0 ? (
        <p className="text-sm text-text-muted">No tiene campos para ajustar.</p>
      ) : !row.canRead ? (
        <p className="text-sm text-text-muted">Sin «Ver» no hay campos que ajustar.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <SetupSearch id={`ps-field-${row.resource}`} label="Buscar un campo" placeholder="Buscar un campo" value={query} onChange={setQuery} />
            <Lock locked={locked}>
              <div role="group" aria-label="Aplicar a todos los campos" className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-text-muted">Todos:</span>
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
            </Lock>
          </div>
          <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface">
            <DataTable
              rows={visible}
              columns={columns}
              rowKey={(f) => f.fieldApiName}
              ariaLabel={`Campos de ${row.label}`}
              cardBreakpoint={0}
              emptyNode={<p className="p-4 text-sm text-text-muted">Ningún campo coincide con «{query}».</p>}
            />
          </div>
        </>
      )}
    </section>
  );
}
