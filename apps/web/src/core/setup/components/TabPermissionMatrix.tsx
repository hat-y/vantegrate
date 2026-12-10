'use client';

import React from 'react';
import { secondaryApiLine } from '../permissions/objectCatalog';
import type { TabSettingRow } from '../permissions/tabCatalog';

export interface TabPermissionMatrixProps {
  rows: TabSettingRow[];
  onChange: (next: TabSettingRow[]) => void;
  disabled?: boolean;
  findQuery?: string;
}

/**
 * Salesforce-shaped Configuración de pestañas matrix: Available | Visible.
 * Visible implies Available when toggled on.
 */
export function TabPermissionMatrix({
  rows,
  onChange,
  disabled = false,
}: TabPermissionMatrixProps) {
  const updateRow = (tabId: string, patch: Partial<TabSettingRow>) => {
    onChange(
      rows.map((row) => {
        if (row.tabId !== tabId) return row;
        const next = { ...row, ...patch };
        if (next.visible) next.available = true;
        if (!next.available) next.visible = false;
        return next;
      }),
    );
  };

  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border-subtle bg-surface px-4 py-8 text-center text-sm text-text-muted">
        No hay tabs en el catálogo.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <caption className="sr-only">Configuración de pestañas</caption>
        <thead>
          <tr className="border-b border-border-subtle bg-surface-alt">
            <th className="px-4 py-3 font-semibold text-text-main">Pestaña</th>
            <th className="px-4 py-3 font-semibold text-text-main">Aplicación</th>
            <th className="px-4 py-3 text-center font-semibold text-text-main">
              Disponible
            </th>
            <th className="px-4 py-3 text-center font-semibold text-text-main">
              Visible
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const apiHint = secondaryApiLine(row.tabLabel, row.tabSlug);
            return (
            <tr
              key={row.tabId}
              className="border-b border-border-subtle last:border-0"
            >
              <td className="px-4 py-3">
                <p className="font-semibold text-text-main">{row.tabLabel}</p>
                {apiHint ? (
                  <p className="font-mono text-[11px] text-text-muted">
                    {apiHint}
                  </p>
                ) : null}
              </td>
              <td className="px-4 py-3 text-text-muted">{row.appLabel}</td>
              <td className="px-4 py-3 text-center">
                <input
                  type="checkbox"
                  checked={row.available}
                  disabled={disabled}
                  aria-label={`Disponible · ${row.tabLabel}`}
                  onChange={(e) =>
                    updateRow(row.tabId, { available: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                />
              </td>
              <td className="px-4 py-3 text-center">
                <input
                  type="checkbox"
                  checked={row.visible}
                  disabled={disabled}
                  aria-label={`Visible · ${row.tabLabel}`}
                  onChange={(e) =>
                    updateRow(row.tabId, { visible: e.target.checked })
                  }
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
