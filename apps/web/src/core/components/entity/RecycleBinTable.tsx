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
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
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

  const restore = (row: RecycleBinRow) => (
    <RestoreEntityButton
      apiName={objectKey} /* arch-guard-exempt: forwards the generic object key, no per-object branching */
      recordId={row.id}
      variant="link"
      onRestored={() => setRestored((prev) => new Set(prev).add(row.id))}
    />
  );

  const columns: DataTableColumn<RecycleBinRow>[] = [
    {
      key: 'name',
      header: 'Nombre',
      cell: (row) => (
        <span className="block truncate font-semibold" title={row.name}>
          {row.name}
        </span>
      ),
    },
    { key: 'deletedAt', header: 'Eliminado el', width: 220, cell: (row) => row.deletedAtLabel },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: 130,
      align: 'right',
      cell: restore,
    },
  ];

  return (
    <DataTable
      rows={visible}
      columns={columns}
      rowKey={(row) => row.id}
      ariaLabel="Registros eliminados"
      scrollContainerTestId="recycle-bin-table"
      rowTestId={() => 'recycle-bin-row'}
      rowProps={(row) => ({ 'data-record-id': row.id })}
      renderMobileCard={(row) => (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-text-main">{row.name}</p>
            <p className="text-xs text-text-muted">{row.deletedAtLabel}</p>
          </div>
          <div className="shrink-0">{restore(row)}</div>
        </div>
      )}
    />
  );
}
