'use client';

// ---------------------------------------------------------------------------
// RecycleBinTable.tsx — the rows of the Recycle Bin of one object (D66).
//
// Salesforce-style "Papelera": the deleted rows the user may restore, each
// with Restaurar. The restore goes through RestoreEntityButton (confirm,
// toast, restoreEntity server action -> POST .../restore); on success the row
// leaves the table at once and the server list refreshes. Without the delete
// capability nothing renders (the backend answers 403 for the list anyway).
// ---------------------------------------------------------------------------

import React, { useState } from 'react';
import RestoreEntityButton from './RestoreEntityButton';
import { usePermissions } from './PermissionProvider';

export interface RecycleBinRow {
  id: string;
  name: string;
  /** Already formatted for display (server-side, fixed time zone). */
  deletedAtLabel: string;
}

export interface RecycleBinTableProps {
  objectKey: string;
  rows: RecycleBinRow[];
}

export default function RecycleBinTable({ objectKey, rows }: RecycleBinTableProps) {
  const { canDelete } = usePermissions();
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  if (!canDelete) return null;
  const visible = rows.filter((r) => !restored.has(r.id));

  if (visible.length === 0) {
    return (
      <div
        data-testid="recycle-bin-empty"
        className="px-4 py-16 text-center text-sm text-text-muted"
      >
        La papelera está vacía.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto" data-testid="recycle-bin-table">
      <table className="w-full text-sm text-left">
        <thead className="text-xs uppercase tracking-wide bg-surface-alt/60 text-text-main">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">
              Nombre
            </th>
            <th scope="col" className="px-4 py-3 font-semibold">
              Eliminado el
            </th>
            <th scope="col" className="px-4 py-3 font-semibold w-32">
              <span className="sr-only">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {visible.map((row) => (
            <tr key={row.id} data-testid="recycle-bin-row" data-record-id={row.id}>
              <td className="px-4 py-3.5 font-semibold text-text-main">{row.name}</td>
              <td className="px-4 py-3.5 text-text-muted">{row.deletedAtLabel}</td>
              <td className="px-4 py-3.5 text-right">
                <RestoreEntityButton
                  apiName={objectKey} /* arch-guard-exempt: forwards the generic object key, no per-object branching */
                  recordId={row.id}
                  variant="link"
                  onRestored={() => setRestored((prev) => new Set(prev).add(row.id))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
