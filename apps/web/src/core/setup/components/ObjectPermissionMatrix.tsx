'use client';

import React from 'react';
import {
  OBJECT_ACTION_LABELS,
  OBJECT_ACTIONS,
  secondaryApiLine,
} from '../permissions/objectCatalog';
import type { ObjectCapabilityRow, ObjectAction } from '../permissions/types';

export interface ObjectPermissionMatrixProps {
  rows: ObjectCapabilityRow[];
  onChange: (rows: ObjectCapabilityRow[]) => void;
  disabled?: boolean;
  /** Substring filter (Find) — matches object label or api name. */
  filterQuery?: string;
}

/**
 * Salesforce-shaped object permission matrix.
 *
 * Crear / Editar share `:write`. Eliminar is independent `:delete`.
 */
export function ObjectPermissionMatrix({
  rows,
  onChange,
  disabled = false,
  filterQuery = '',
}: ObjectPermissionMatrixProps) {
  const q = filterQuery.trim().toLowerCase();
  const visible = q
    ? rows.filter((row) => {
        const hay = `${row.label} ${row.resource}`.toLowerCase();
        return hay.includes(q);
      })
    : rows;

  const toggle = (resource: string, action: ObjectAction, checked: boolean) => {
    onChange(
      rows.map((row) => {
        if (row.resource !== resource) return row;
        if (action === 'read') {
          return { ...row, canRead: checked };
        }
        if (action === 'delete') {
          return { ...row, canDelete: checked };
        }
        // Crear / Editar stay in sync on `:write`.
        return {
          ...row,
          canCreate: checked,
          canEdit: checked,
        };
      }),
    );
  };

  const isChecked = (row: ObjectCapabilityRow, action: ObjectAction): boolean => {
    if (action === 'read') return row.canRead;
    if (action === 'create') return row.canCreate;
    if (action === 'edit') return row.canEdit;
    return row.canDelete;
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-xs text-text-muted">
        Este objeto no está en el catálogo de Object Settings.
      </div>
    );
  }

  if (visible.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-xs text-text-muted">
        Ningún objeto coincide con la búsqueda.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface">
      <table className="w-full min-w-[32rem] text-left text-sm">
        <caption className="sr-only">
          Permisos de objeto: Leer, Crear, Editar y Eliminar
        </caption>
        <thead>
          <tr className="border-b border-border-subtle bg-surface-alt">
            <th scope="col" className="px-4 py-3 font-semibold text-text-main">
              Objeto
            </th>
            {OBJECT_ACTIONS.map((action) => (
              <th
                key={action}
                scope="col"
                className="px-3 py-3 text-center font-semibold text-text-main"
              >
                {OBJECT_ACTION_LABELS[action]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const apiHint = secondaryApiLine(row.label, row.resource);
            return (
            <tr
              key={row.resource}
              className="border-b border-border-subtle last:border-b-0"
            >
              <th
                scope="row"
                className="px-4 py-3 font-medium text-text-main"
              >
                <p className="font-semibold text-text-main">{row.label}</p>
                {apiHint ? (
                  <p className="font-mono text-[11px] text-text-muted">
                    {apiHint}
                  </p>
                ) : null}
              </th>
              {OBJECT_ACTIONS.map((action) => {
                const id = `${row.resource}-${action}`;
                return (
                  <td key={action} className="px-3 py-3 text-center">
                    <input
                      id={id}
                      type="checkbox"
                      checked={isChecked(row, action)}
                      disabled={disabled}
                      onChange={(e) =>
                        toggle(row.resource, action, e.target.checked)
                      }
                      aria-label={`${OBJECT_ACTION_LABELS[action]} en ${row.label}`}
                      className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                    />
                  </td>
                );
              })}
            </tr>
            );
          })}
        </tbody>
      </table>
      <p className="border-t border-border-subtle px-4 py-2 text-[11px] text-text-muted">
        Crear y Editar comparten{' '}
        <span className="font-mono">:write</span>. Eliminar usa{' '}
        <span className="font-mono">:delete</span>.
      </p>
    </div>
  );
}
