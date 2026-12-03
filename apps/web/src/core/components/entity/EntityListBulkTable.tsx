'use client';

// ---------------------------------------------------------------------------
// EntityListBulkTable — checkbox selection + bulk soft-delete for EntityList.
// Cell rendering stays with the server parent via `renderCell` / row slots;
// this client owns selection state and the bulk action bar only.
// ---------------------------------------------------------------------------

import {
  useCallback,
  useMemo,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import type { RecordEnvelope } from '@/custom/types/customObjects';
import { bulkDeleteEntities } from './BulkDelete.actions';
import { usePermissions } from './PermissionProvider';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';

export interface EntityListBulkRow {
  record: RecordEnvelope;
  cells: ReactNode;
  actions: ReactNode;
  disabled?: boolean;
  disabledTitle?: string;
}

export interface EntityListBulkTableProps {
  objectKey: string;
  columnCount: number;
  headerCells: ReactNode;
  rows: EntityListBulkRow[];
  emptyMessage?: string;
}

export default function EntityListBulkTable({
  objectKey,
  columnCount,
  headerCells,
  rows,
  emptyMessage = 'Ningún registro de esta página coincide con la búsqueda.',
}: EntityListBulkTableProps) {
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

  const allSelected =
    selectableIds.length > 0 &&
    selectableIds.every((id) => selected.has(id));
  const someSelected = selectableIds.some((id) => selected.has(id));

  const toggleAll = useCallback(() => {
    setSelected((prev) => {
      if (selectableIds.every((id) => prev.has(id))) return new Set();
      return new Set(selectableIds);
    });
  }, [selectableIds]);

  const toggleOne = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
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
        const result = await bulkDeleteEntities({
          apiName: objectKey,
          recordIds: ids,
        });
        if (result.failedId) {
          toast({
            type: 'error',
            title: 'Eliminación parcial',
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
        clearSelection();
        router.refresh();
      });
    })();
  }, [selected, objectKey, toast, clearSelection, router, showConfirm]);

  const showBulk = canDelete && selectableIds.length > 0;
  const selectedCount = Array.from(selected).filter((id) =>
    selectableIds.includes(id),
  ).length;

  return (
    <div data-testid="entity-list-bulk-table">
      {dialog}
      {showBulk && selectedCount > 0 ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-primary-soft/50 px-4 py-2.5"
          data-testid="entity-list-bulk-bar"
          role="status"
        >
          <p className="text-sm font-medium text-text-main">
            {selectedCount === 1
              ? '1 seleccionado'
              : `${selectedCount} seleccionados`}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="min-h-8 px-2.5 rounded-md text-xs font-semibold text-text-muted hover:text-text-main hover:bg-surface"
              onClick={clearSelection}
              disabled={pending}
            >
              Quitar selección
            </button>
            <button
              type="button"
              className="min-h-8 px-3 rounded-md text-xs font-semibold text-white bg-status-danger hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              onClick={runBulkDelete}
              disabled={pending}
              data-testid="entity-list-bulk-delete"
            >
              {pending ? 'Eliminando…' : 'Eliminar'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto" data-testid="entity-list-table">
        <table className="w-full text-sm text-left">
          <thead className="text-xs uppercase tracking-wide bg-surface-alt/60 text-text-main">
            <tr>
              {showBulk ? (
                <th key="bulk-select" className="px-3 py-3 w-10" scope="col">
                  <input
                    type="checkbox"
                    className="size-4 rounded border-border-subtle text-primary focus:ring-primary/40"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected && !allSelected;
                    }}
                    onChange={toggleAll}
                    aria-label="Seleccionar todos en esta página"
                    data-testid="entity-list-select-all"
                  />
                </th>
              ) : null}
              {headerCells}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columnCount + (showBulk ? 1 : 0)}
                  className="px-4 py-12 text-center text-sm text-text-muted"
                  data-testid="entity-list-no-matches"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map(({ record, cells, actions, disabled, disabledTitle }) => {
                const checked = selected.has(record.id);
                return (
                  <tr
                    key={record.id}
                    aria-disabled={disabled ? true : undefined}
                    title={disabled ? disabledTitle : undefined}
                    className={
                      disabled
                        ? 'border-b border-border-subtle last:border-b-0 pointer-events-none opacity-60'
                        : checked
                          ? 'border-b border-border-subtle last:border-b-0 bg-primary-soft/30'
                          : 'border-b border-border-subtle last:border-b-0 hover:bg-primary-soft/40 transition-colors'
                    }
                  >
                    {showBulk ? (
                      <td key="bulk-select" className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          className="size-4 rounded border-border-subtle text-primary focus:ring-primary/40"
                          checked={checked}
                          disabled={disabled || pending}
                          onChange={() => toggleOne(record.id)}
                          aria-label={`Seleccionar registro ${record.id}`}
                          data-testid={`entity-list-select-${record.id}`}
                        />
                      </td>
                    ) : null}
                    {cells}
                    {actions}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
