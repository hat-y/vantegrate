'use client';

import React from 'react';
import { secondaryApiLine } from '../permissions/objectCatalog';
import type { FieldPermissionRow } from '../permissions/fieldCatalog';

export interface FieldPermissionMatrixProps {
  rows: FieldPermissionRow[];
  onChange: (rows: FieldPermissionRow[]) => void;
  disabled?: boolean;
  /** Substring filter (Find) — matches object label, field label, or api name. */
  filterQuery?: string;
}

/**
 * Salesforce Field Permissions table: Field | Read Access | Edit Access.
 */
export function FieldPermissionMatrix({
  rows,
  onChange,
  disabled = false,
  filterQuery = '',
}: FieldPermissionMatrixProps) {
  const q = filterQuery.trim().toLowerCase();
  const visible = q
    ? rows.filter((row) => {
        const hay = `${row.objectLabel} ${row.fieldLabel} ${row.resource}.${row.fieldApiName}`.toLowerCase();
        return hay.includes(q);
      })
    : rows;

  const toggle = (
    resource: string,
    fieldApiName: string,
    action: 'read' | 'edit',
    checked: boolean,
  ) => {
    onChange(
      rows.map((row) => {
        if (row.resource !== resource || row.fieldApiName !== fieldApiName) {
          return row;
        }
        if (action === 'read') {
          // SF: turning off Read also turns off Edit.
          return {
            ...row,
            canRead: checked,
            canEdit: checked ? row.canEdit : false,
          };
        }
        // SF: turning on Edit implies Read.
        return {
          ...row,
          canEdit: checked,
          canRead: checked ? true : row.canRead,
        };
      }),
    );
  };

  if (visible.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-xs text-text-muted">
        No hay campos que coincidan con la búsqueda.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface">
      <table className="w-full min-w-[28rem] text-left text-sm">
        <caption className="sr-only">
          Permisos de campo: acceso de lectura y edición por campo
        </caption>
        <thead>
          <tr className="border-b border-border-subtle bg-surface-alt">
            <th scope="col" className="px-4 py-3 font-semibold text-text-main">
              Campo
            </th>
            <th
              scope="col"
              className="px-3 py-3 text-center font-semibold text-text-main"
            >
              Lectura
            </th>
            <th
              scope="col"
              className="px-3 py-3 text-center font-semibold text-text-main"
            >
              Edición
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const rowKey = `${row.resource}.${row.fieldApiName}`;
            const singleObjectContext =
              visible.length > 0 &&
              visible.every((r) => r.resource === visible[0]?.resource);
            const primaryLabel = singleObjectContext
              ? row.fieldLabel
              : `${row.objectLabel}.${row.fieldLabel}`;
            const apiHint = singleObjectContext
              ? secondaryApiLine(row.fieldLabel, row.fieldApiName)
              : secondaryApiLine(primaryLabel, rowKey);
            return (
              <tr
                key={rowKey}
                className="border-b border-border-subtle last:border-b-0"
              >
                <th scope="row" className="px-4 py-3 font-medium text-text-main">
                  <p className="font-semibold text-text-main">{primaryLabel}</p>
                  {apiHint ? (
                    <p className="font-mono text-[11px] text-text-muted">
                      {apiHint}
                    </p>
                  ) : null}
                </th>
                <td className="px-3 py-3 text-center">
                  <input
                    id={`${rowKey}-read`}
                    type="checkbox"
                    checked={row.canRead}
                    disabled={disabled}
                    onChange={(e) =>
                      toggle(row.resource, row.fieldApiName, 'read', e.target.checked)
                    }
                    aria-label={`Lectura en ${row.objectLabel}.${row.fieldLabel}`}
                    className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                  />
                </td>
                <td className="px-3 py-3 text-center">
                  <input
                    id={`${rowKey}-edit`}
                    type="checkbox"
                    checked={row.canEdit}
                    disabled={disabled}
                    onChange={(e) =>
                      toggle(row.resource, row.fieldApiName, 'edit', e.target.checked)
                    }
                    aria-label={`Edición en ${row.objectLabel}.${row.fieldLabel}`}
                    className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
