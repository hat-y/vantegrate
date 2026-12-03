'use client';

import React from 'react';
import type {
  ConsoleFeatureDef,
  FeatureCapabilityRow,
} from '../permissions/featureCatalog';

export interface FeaturePermissionMatrixProps {
  def: ConsoleFeatureDef;
  row: FeatureCapabilityRow;
  onChange: (next: FeatureCapabilityRow) => void;
  disabled?: boolean;
}

/**
 * Feature grants for a console tool (Leer / Ejecutar / Enviar / …).
 */
export function FeaturePermissionMatrix({
  def,
  row,
  onChange,
  disabled = false,
}: FeaturePermissionMatrixProps) {
  const toggle = (action: string, checked: boolean) => {
    onChange({
      ...row,
      enabled: { ...row.enabled, [action]: checked },
    });
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-border-subtle bg-surface shadow-card">
      <table className="w-full min-w-[24rem] text-left text-sm">
        <caption className="sr-only">
          Permisos de feature · {def.label}
        </caption>
        <thead>
          <tr className="border-b border-border-subtle bg-surface-alt">
            <th className="px-4 py-3 font-semibold text-text-main">Permiso</th>
            <th className="px-4 py-3 text-center font-semibold text-text-main">
              Permitido
            </th>
          </tr>
        </thead>
        <tbody>
          {def.actions.map((a) => (
            <tr
              key={a.action}
              className="border-b border-border-subtle last:border-0"
            >
              <td className="px-4 py-3">
                <p className="font-semibold text-text-main">{a.label}</p>
                <p className="font-mono text-[11px] text-text-muted">
                  {def.resource}:{a.action}
                </p>
              </td>
              <td className="px-4 py-3 text-center">
                <input
                  type="checkbox"
                  checked={Boolean(row.enabled[a.action])}
                  disabled={disabled}
                  aria-label={`${a.label} · ${def.label}`}
                  onChange={(e) => toggle(a.action, e.target.checked)}
                  className="h-4 w-4 rounded border-border-subtle text-primary focus:ring-2 focus:ring-primary disabled:opacity-40"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
