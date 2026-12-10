'use client';

import React from 'react';
import { secondaryApiLine } from '../permissions/objectCatalog';
import {
  isObjectActionChecked,
  OBJECT_MATRIX_ACTIONS,
  toggleObjectAction,
  type ObjectMatrixAction,
  type ObjectMatrixRow,
} from '../permissions/grantsMatrix';

const ACTION_LABELS: Record<ObjectMatrixAction, string> = {
  read: 'Leer',
  create: 'Crear',
  edit: 'Editar',
  delete: 'Eliminar',
  view_all: 'Ver todo',
  modify_all: 'Modificar todo',
};

export interface ObjectPermissionMatrixProps {
  rows: ObjectMatrixRow[];
  onChange: (rows: ObjectMatrixRow[]) => void;
  disabled?: boolean;
  /** Substring filter (Find) — matches object label or api name. */
  filterQuery?: string;
}

/**
 * Salesforce-shaped object permission matrix.
 *
 * One column per Rust object action (`read`, `create`, `edit`, `delete`, `view_all`,
 * `modify_all`). Salesforce implications are applied when checking, in the UI only.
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

  const toggle = (
    resource: string,
    action: ObjectMatrixAction,
    checked: boolean,
  ) => {
    onChange(
      rows.map((row) =>
        row.resource === resource ? toggleObjectAction(row, action, checked) : row,
      ),
    );
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-xs text-text-muted">
        Este objeto no está en el catálogo de Configuración de objetos.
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
      <table className="w-full min-w-[44rem] text-left text-sm">
        <caption className="sr-only">
          Permisos de objeto: Leer, Crear, Editar, Eliminar, Ver todo y Modificar todo
        </caption>
        <thead>
          <tr className="border-b border-border-subtle bg-surface-alt">
            <th scope="col" className="px-4 py-3 font-semibold text-text-main">
              Objeto
            </th>
            {OBJECT_MATRIX_ACTIONS.map((action) => (
              <th
                key={action}
                scope="col"
                className="px-3 py-3 text-center font-semibold text-text-main"
              >
                {ACTION_LABELS[action]}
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
              {OBJECT_MATRIX_ACTIONS.map((action) => {
                const id = `${row.resource}-${action}`;
                return (
                  <td key={action} className="px-3 py-3 text-center">
                    <input
                      id={id}
                      type="checkbox"
                      checked={isObjectActionChecked(row, action)}
                      disabled={disabled}
                      onChange={(e) =>
                        toggle(row.resource, action, e.target.checked)
                      }
                      aria-label={`${ACTION_LABELS[action]} en ${row.label}`}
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
        Modificar todo incluye Ver todo, Leer, Editar y Eliminar; Ver todo y Editar
        incluyen Leer.
      </p>
    </div>
  );
}
