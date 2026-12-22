'use client';

// ---------------------------------------------------------------------------
// EntityListBulkTable — checkbox selection + bulk soft-delete for EntityList.
// Cell rendering stays with the server parent via `renderCell` / row slots;
// this client owns selection state and the bulk action bar only.
// ---------------------------------------------------------------------------

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import type { RecordEnvelope } from '@/core/types/customObjects';
import { bulkDeleteEntities } from './BulkDelete.actions';
import { usePermissions } from './PermissionProvider';
import { useConfirm } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { rethrowNavigation } from './actionErrors';

export interface EntityListCardField {
  key: string;
  label: string;
  value: ReactNode;
  isPrimary?: boolean;
}

export interface EntityListBulkRow {
  record: RecordEnvelope;
  cells: ReactNode;
  actions: ReactNode;
  cardFields?: EntityListCardField[];
  cardActions?: ReactNode;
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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    const left = el.scrollLeft > 2;
    const right = maxScroll - el.scrollLeft > 2;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      setContainerWidth(el.clientWidth);
      updateOverflow();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateOverflow]);

  useEffect(() => {
    updateOverflow();
  }, [rows.length, columnCount, updateOverflow]);

  const isCompact =
    containerWidth > 0 &&
    containerWidth < 640 &&
    rows.length > 0 &&
    rows.every((r) => Boolean(r.cardFields?.length));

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
  const selectedCount = Array.from(selected).filter((id) =>
    selectableIds.includes(id),
  ).length;

  return (
    <div ref={rootRef} className="@container relative min-w-0" data-testid="entity-list-bulk-table">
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

      {isCompact ? (
        <div
          role="list"
          data-testid="entity-list-cards"
          className="divide-y divide-border-subtle"
        >
          {rows.map(({ record, cardFields, cardActions, disabled, disabledTitle }) => {
            const checked = selected.has(record.id);
            const primary = cardFields?.find((f) => f.isPrimary) ?? cardFields?.[0];
            const rest = (cardFields ?? []).filter((f) => f !== primary).slice(0, 4);
            return (
              <div
                key={record.id}
                role="listitem"
                data-disabled={disabled ? 'true' : undefined}
                title={disabled ? disabledTitle : undefined}
                className={[
                  'px-3.5 py-3 space-y-2 transition-colors',
                  disabled
                    ? 'pointer-events-none opacity-60'
                    : checked
                      ? 'bg-primary-soft/30'
                      : 'hover:bg-primary-soft/20',
                ].join(' ')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {showBulk ? (
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 rounded border-border-subtle text-primary focus:ring-primary/40"
                        checked={checked}
                        disabled={disabled || pending}
                        onChange={() => toggleOne(record.id)}
                        aria-label={`Seleccionar registro ${record.id}`}
                        data-testid={`entity-list-select-${record.id}`}
                      />
                    ) : null}
                    <div className="min-w-0 truncate text-sm font-semibold text-text-main">
                      {primary?.value}
                    </div>
                  </div>
                  {cardActions ? <div className="shrink-0">{cardActions}</div> : null}
                </div>
                {rest.length > 0 ? (
                  <dl className="grid grid-cols-1 gap-1 text-xs">
                    {rest.map((f) => (
                      <div key={f.key} className="flex items-baseline justify-between gap-3">
                        <dt className="shrink-0 font-semibold uppercase tracking-wide text-text-muted">
                          {f.label}
                        </dt>
                        <dd className="min-w-0 truncate text-right text-sm text-text-main">
                          {f.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className="relative min-w-0"
          data-overflow-left={overflow.left ? 'true' : 'false'}
          data-overflow-right={overflow.right ? 'true' : 'false'}
        >
          {overflow.left ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-20 w-4 bg-gradient-to-r from-deep-navy/10 to-transparent"
            />
          ) : null}
          {overflow.right ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-20 w-6 bg-gradient-to-l from-deep-navy/12 to-transparent"
            />
          ) : null}
          <div
            ref={scrollRef}
            onScroll={updateOverflow}
            className="overflow-x-auto overscroll-x-contain"
            data-testid="entity-list-table"
          >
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
      )}
    </div>
  );
}
