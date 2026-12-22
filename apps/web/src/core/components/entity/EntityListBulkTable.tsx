'use client';

/** Client side of EntityList: the server sends rendered cells, `DataTable` draws them. */

import { useCallback, useMemo, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { RecordEnvelope } from '@/core/types/customObjects';
import { bulkDeleteEntities } from './BulkDelete.actions';
import { usePermissions } from './PermissionProvider';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';
import SortableHeader from './SortableHeader';

export interface EntityListColumn {
  key: string;
  label: string;
  /** Present on columns whose header sorts the list. */
  sort?: { objectApiName: string; fieldApiName: string };
  role?: 'name' | 'status';
  align?: 'left' | 'right';
  width?: number;
  minWidth?: number;
}

export interface EntityListCell {
  content: ReactNode;
  empty?: boolean;
}

export interface EntityListBulkRow {
  record: RecordEnvelope;
  /** One per column, in column order. */
  cells: EntityListCell[];
  actions: ReactNode;
  disabled?: boolean;
  disabledTitle?: string;
}

export interface EntityListBulkTableProps {
  objectKey: string;
  columns: EntityListColumn[];
  rows: EntityListBulkRow[];
}

const CARD_FIELDS = 3;
const ACTIONS_COL_PX = 64;

const rowId = (row: EntityListBulkRow) => row.record.id;

export default function EntityListBulkTable({ objectKey, columns, rows }: EntityListBulkTableProps) {
  const { canDelete } = usePermissions();
  const router = useRouter();
  const { toast } = useToast();
  const { showConfirm, dialog } = useConfirm();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [pending, startTransition] = useTransition();

  const selectableIds = useMemo(
    () => rows.filter((r) => !r.disabled).map((r) => r.record.id),
    [rows],
  );

  const toggleOne = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const runBulkDelete = useCallback(() => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    const countLabel =
      ids.length === 1
        ? '1 registro seleccionado'
        : `${ids.length} registros seleccionados`;

    void (async () => {
      const ok = await showConfirm({
        title: 'Eliminar selección',
        message: (
          <>
            ¿Eliminar {countLabel}? Podrás restaurarlos desde el listado o la
            ficha del registro.
          </>
        ),
        confirmLabel: 'Eliminar',
        cancelLabel: 'Cancelar',
        destructive: true,
      });
      if (!ok) return;

      startTransition(async () => {
        let result: Awaited<ReturnType<typeof bulkDeleteEntities>>;
        try {
          result = await bulkDeleteEntities({ apiName: objectKey, recordIds: ids });
        } catch (error) {
          rethrowNavigation(error);
          toast({
            type: 'error',
            title: 'No se pudo eliminar',
            description: userMessage(error, 'Revisá tu conexión e intentá de nuevo.'),
          });
          router.refresh();
          return;
        }
        if (result.failedId) {
          toast({
            type: 'error',
            title: result.deleted > 0 ? 'Eliminación parcial' : 'No se pudo eliminar',
            description:
              result.deleted > 0
                ? `Se eliminaron ${result.deleted}. Falló uno — reintentá el resto.`
                : result.error ?? 'No se pudo eliminar.',
          });
        } else {
          toast({
            type: 'success',
            title:
              result.deleted === 1
                ? 'Registro eliminado'
                : `${result.deleted} registros eliminados`,
            description: 'Podés restaurarlos cuando quieras.',
          });
        }
        // What was not deleted stays selected for the next try.
        if (result.failedId) setSelected(new Set(ids.slice(result.deleted)));
        else clearSelection();
        router.refresh();
      });
    })();
  }, [selected, objectKey, toast, clearSelection, router, showConfirm]);

  const showBulk = canDelete && selectableIds.length > 0;
  const selectedCount = selectableIds.filter((id) => selected.has(id)).length;
  const selectRowLabel = (row: EntityListBulkRow) => `Seleccionar registro ${row.record.id}`;

  const tableColumns: DataTableColumn<EntityListBulkRow>[] = [
    ...columns.map((column, index): DataTableColumn<EntityListBulkRow> => {
      const { sort } = column;
      return {
        key: column.key,
        header: column.label,
        align: column.align,
        width: column.width,
        minWidth: column.minWidth,
        cellClassName: column.align === 'right' ? 'tabular-nums' : undefined,
        renderHeaderCell: sort
          ? (className) => (
              <SortableHeader
                key={column.key}
                className={className}
                fieldId={column.key}
                fieldApiName={sort.fieldApiName}
                label={column.label}
                objectApiName={sort.objectApiName}
              />
            )
          : undefined,
        cell: (row) => row.cells[index]?.content,
      };
    }),
    {
      key: '__actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      width: ACTIONS_COL_PX,
      align: 'right',
      cell: (row) => row.actions,
    },
  ];

  const nameIndex = Math.max(0, columns.findIndex((c) => c.role === 'name'));
  const statusIndex = columns.findIndex((c) => c.role === 'status');

  const renderCard = (row: EntityListBulkRow, { selected: checked }: { selected: boolean }) => {
    const status = row.cells[statusIndex];
    const fields = columns
      .map((column, index) => ({ column, index, cell: row.cells[index] }))
      .filter(
        ({ index, cell }) => index !== nameIndex && index !== statusIndex && cell && !cell.empty,
      )
      .slice(0, CARD_FIELDS);
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          {showBulk ? (
            <label className="-ml-2 flex size-11 shrink-0 items-center justify-center">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={checked}
                disabled={row.disabled || pending}
                onChange={(ev) => toggleOne(row.record.id, ev.target.checked)}
                aria-label={selectRowLabel(row)}
              />
            </label>
          ) : null}
          <div className="min-w-0 flex-1 text-sm font-semibold text-text-main [&_a]:flex [&_a]:min-h-11 [&_a]:max-w-full [&_a]:items-center [&_a]:whitespace-normal [&_a]:break-words [&_a>span]:max-w-full [&_a>span]:whitespace-normal">
            {row.cells[nameIndex]?.content}
          </div>
          {status && !status.empty ? <div className="shrink-0">{status.content}</div> : null}
          <div className="shrink-0">{row.actions}</div>
        </div>
        {fields.length > 0 ? (
          <dl className="space-y-1">
            {fields.map(({ column, cell }) => (
              <div key={column.key} className="flex items-baseline justify-between gap-3">
                <dt className="shrink-0 text-xs font-semibold uppercase tracking-wide text-text-muted">
                  {column.label}
                </dt>
                <dd className="min-w-0 text-right text-sm tabular-nums text-text-main [&>div]:overflow-visible [&_a]:-my-3 [&_a]:min-h-11">
                  {cell.content}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    );
  };

  return (
    <div className="min-w-0" data-testid="entity-list-bulk-table">
      {dialog}
      <DataTable
        rows={rows}
        columns={tableColumns}
        rowKey={rowId}
        ariaLabel="Registros"
        scrollContainerTestId="entity-list-table"
        selection={
          showBulk
            ? {
                selectedIds: selected,
                onToggleRow: toggleOne,
                onToggleAll: (checked) => setSelected(new Set(checked ? selectableIds : [])),
                isRowSelectable: (row) => !row.disabled,
                selectAllLabel: 'Seleccionar todos en esta página',
                selectRowLabel,
                disabled: pending,
              }
            : undefined
        }
        rowProps={(row) =>
          row.disabled ? { 'aria-disabled': true, title: row.disabledTitle } : {}
        }
        rowClassName={(row) =>
          row.disabled ? 'pointer-events-none opacity-60' : 'hover:bg-primary-soft/40'
        }
        renderMobileCard={renderCard}
        bulkBar={
          showBulk && selectedCount > 0 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-primary-soft/50 px-4 py-2.5"
              data-testid="entity-list-bulk-bar"
              role="status"
            >
              <p className="text-sm font-medium text-text-main">
                {selectedCount === 1 ? '1 seleccionado' : `${selectedCount} seleccionados`}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="min-h-11 sm:min-h-9 px-2.5 rounded-md text-xs font-semibold text-text-muted hover:text-text-main hover:bg-surface"
                  onClick={clearSelection}
                  disabled={pending}
                >
                  Quitar selección
                </button>
                <button
                  type="button"
                  className="min-h-11 sm:min-h-9 px-3 rounded-md text-xs font-semibold text-white bg-status-danger hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  onClick={runBulkDelete}
                  disabled={pending}
                  data-testid="entity-list-bulk-delete"
                >
                  {pending ? 'Eliminando…' : 'Eliminar'}
                </button>
              </div>
            </div>
          ) : null
        }
      />
    </div>
  );
}
