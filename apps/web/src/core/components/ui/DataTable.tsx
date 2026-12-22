'use client';

/**
 * DataTable — unified responsive table primitive for Vantegrate Core.
 *
 * Adapts to its own container width (not only window viewport), so docking VantiOS,
 * resizing a split pane, laptop screens, and mobile viewports all stay legible:
 *  - Wide container: full table with guaranteed minimum column widths (no column overlap).
 *  - Intermediate container (e.g. Laptop + VantiOS): controlled horizontal scroll with
 *    left/right overflow edge shadows and sticky header.
 *  - Narrow container (< cardBreakpoint, default 640px): stacked cards rendered cleanly
 *    without duplicating DOM nodes (only the active branch mounts).
 *
 * Supports optional column sorting (`asc -> desc -> none`, `aria-sort`), row selection
 * (including per-row `isRowSelectable`), custom mobile card rendering, and controlled
 * pagination via `DataTablePagination`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import EmptyState from '@/core/components/ui/EmptyState';

export type SortDirection = 'asc' | 'desc';

export interface DataTableSort {
  key: string;
  direction: SortDirection;
}

export interface DataTableColumn<T> {
  key: string;
  /** Text label used for headers, mobile cards, and accessibility. */
  header: string;
  /** Optional custom header node (e.g. icon header with sr-only label). */
  headerNode?: ReactNode;
  /** Replaces the whole `<th>` (a header that owns its sort state); receives the header classes. */
  renderHeaderCell?: (className: string) => ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  /** Fixed pixel width (table-fixed `<col>`). */
  width?: number;
  /** Minimum pixel width for elastic columns (default 140px, preventing collapse). */
  minWidth?: number;
  /** Enable click-to-sort on this column when `onSortChange` is provided. */
  sortable?: boolean;
  /** Show this column in default mobile cards (`'primary' | 'secondary' | 'hide'`). */
  mobilePriority?: 'primary' | 'secondary' | 'hide';
  headerClassName?: string;
  cellClassName?: string;
  /** The cell names its row (`<th scope="row">`). */
  rowHeader?: boolean;
}

export interface DataTableSelection<T> {
  selectedIds: ReadonlySet<string>;
  onToggleRow: (id: string, selected: boolean) => void;
  onToggleAll: (selected: boolean) => void;
  /** Defaults to all rows selectable. */
  isRowSelectable?: (row: T) => boolean;
  selectAllLabel?: string;
  selectRowLabel?: (row: T) => string;
  /** Locks every checkbox, for example while a bulk action runs. */
  disabled?: boolean;
}

export interface DataTableProps<T> {
  rows: readonly T[];
  columns: readonly DataTableColumn<T>[];
  rowKey: (row: T) => string;
  ariaLabel: string;
  caption?: string;
  /** Optional active sort state. */
  sort?: DataTableSort | null;
  onSortChange?: (next: DataTableSort | null) => void;
  /** Optional checkbox selection column. */
  selection?: DataTableSelection<T>;
  onRowClick?: (row: T) => void;
  onRowMouseEnter?: (row: T) => void;
  rowTestId?: (row: T) => string;
  rowClassName?: (row: T) => string;
  /** Extra attributes of a row and of its card. */
  rowProps?: (row: T) => React.HTMLAttributes<HTMLElement> & { [data: `data-${string}`]: string };
  /** Custom mobile card renderer; falls back to stacked key/value cards. */
  renderMobileCard?: (row: T, helpers: { selected: boolean; selectable: boolean }) => ReactNode;
  /** Container width (px) below which mobile cards render. Default 640. Set 0 to disable cards. */
  cardBreakpoint?: number;
  /** Optional max height class for sticky-header scroll container (e.g. `max-h-[36rem]`). */
  maxHeightClass?: string;
  scrollContainerTestId?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  /** Optional custom empty node (e.g. inline message row). */
  emptyNode?: ReactNode;
  /** Optional bulk actions bar rendered above the table when selection is active. */
  bulkBar?: ReactNode;
}

const DEFAULT_ELASTIC_MIN_PX = 140;
const CHECKBOX_COL_PX = 44;

const TH_BASE =
  'px-3 py-3 text-xs font-semibold uppercase leading-4 tracking-wider whitespace-nowrap overflow-hidden text-ellipsis text-text-muted';
const TD_BASE =
  'px-3 py-3 align-middle overflow-hidden text-ellipsis whitespace-nowrap border-t border-border-subtle';

export function nextSortState(
  current: DataTableSort | null | undefined,
  key: string,
): DataTableSort | null {
  if (!current || current.key !== key) return { key, direction: 'asc' };
  if (current.direction === 'asc') return { key, direction: 'desc' };
  return null;
}

export function computeTableMinWidth<T>(
  columns: readonly DataTableColumn<T>[],
  hasSelection: boolean,
): number {
  const colsSum = columns.reduce(
    (sum, col) => sum + (col.width ?? col.minWidth ?? DEFAULT_ELASTIC_MIN_PX),
    0,
  );
  return colsSum + (hasSelection ? CHECKBOX_COL_PX : 0);
}

export default function DataTable<T>({
  rows,
  columns,
  rowKey,
  ariaLabel,
  caption,
  sort = null,
  onSortChange,
  selection,
  onRowClick,
  onRowMouseEnter,
  rowTestId,
  rowClassName,
  rowProps,
  renderMobileCard,
  cardBreakpoint = 640,
  maxHeightClass,
  scrollContainerTestId,
  emptyTitle = 'Sin resultados',
  emptyDescription,
  emptyAction,
  emptyNode,
  bulkBar,
}: DataTableProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [overflow, setOverflow] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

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
  }, [columns.length, rows.length, updateOverflow]);

  const isCompact = cardBreakpoint > 0 && containerWidth > 0 && containerWidth < cardBreakpoint;
  const tableMinWidth = useMemo(
    () => computeTableMinWidth(columns, Boolean(selection)),
    [columns, selection],
  );

  const selectableRows = useMemo(() => {
    if (!selection) return [];
    const pred = selection.isRowSelectable;
    return pred ? rows.filter(pred) : [...rows];
  }, [rows, selection]);

  const allSelected =
    Boolean(selection) &&
    selectableRows.length > 0 &&
    selectableRows.every((r) => selection!.selectedIds.has(rowKey(r)));
  const someSelected =
    Boolean(selection) &&
    !allSelected &&
    selectableRows.some((r) => selection!.selectedIds.has(rowKey(r)));

  if (rows.length === 0) {
    if (emptyNode) {
      return (
        <div ref={rootRef} className="@container">
          {bulkBar}
          {emptyNode}
        </div>
      );
    }
    return (
      <div ref={rootRef} className="@container">
        {bulkBar}
        <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
      </div>
    );
  }

  const mobileColumns = columns.filter((c) => c.mobilePriority !== 'hide');

  return (
    <div ref={rootRef} className="@container relative min-w-0">
      {bulkBar}

      {isCompact ? (
        <div
          role="list"
          aria-label={ariaLabel}
          data-testid="data-table-cards"
          className="divide-y divide-border-subtle"
        >
          {rows.map((row) => {
            const key = rowKey(row);
            const selected = selection?.selectedIds.has(key) ?? false;
            const selectable = selection ? (selection.isRowSelectable?.(row) ?? true) : false;
            const clickable = Boolean(onRowClick);

            return (
              <div
                key={key}
                {...rowProps?.(row)}
                role="listitem"
                data-testid={rowTestId?.(row)}
                onMouseEnter={onRowMouseEnter ? () => onRowMouseEnter(row) : undefined}
                onClick={
                  clickable
                    ? (ev) => {
                        const target = ev.target as HTMLElement;
                        if (target.closest('input,a,button,select')) return;
                        onRowClick!(row);
                      }
                    : undefined
                }
                className={[
                  'px-3.5 py-3 transition-colors',
                  clickable ? 'cursor-pointer hover:bg-surface-alt/70' : '',
                  selected ? 'bg-primary-soft/50' : '',
                  rowClassName?.(row) ?? '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {renderMobileCard ? (
                  renderMobileCard(row, { selected, selectable })
                ) : (
                  <div className="space-y-1.5">
                    {selection && selectable ? (
                      <div className="flex items-center gap-2 pb-1">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={selected}
                          disabled={selection.disabled}
                          aria-label={
                            selection.selectRowLabel?.(row) ?? `Seleccionar ${key}`
                          }
                          onChange={(ev) => selection.onToggleRow(key, ev.target.checked)}
                        />
                        <span className="text-xs font-medium text-text-muted">Seleccionar</span>
                      </div>
                    ) : null}
                    {mobileColumns.map((col) => (
                      <div key={col.key} className="flex items-baseline justify-between gap-3">
                        <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-text-muted">
                          {col.header}
                        </span>
                        <div className="min-w-0 truncate text-right text-sm text-text-main">
                          {col.cell(row)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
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
            data-testid={scrollContainerTestId ?? 'data-table-scroll'}
            onScroll={updateOverflow}
            className={['overflow-x-auto overscroll-x-contain', maxHeightClass ?? '']
              .filter(Boolean)
              .join(' ')}
          >
            <table
              className="w-full table-fixed border-collapse text-left text-sm"
              style={{ minWidth: `${tableMinWidth}px` }}
              aria-label={ariaLabel}
            >
              {caption ? <caption className="sr-only">{caption}</caption> : null}
              <colgroup>
                {selection ? <col style={{ width: CHECKBOX_COL_PX }} /> : null}
                {columns.map((col) =>
                  col.width ? (
                    <col key={col.key} style={{ width: col.width }} />
                  ) : (
                    <col key={col.key} />
                  ),
                )}
              </colgroup>
              <thead className="sticky top-0 z-10 bg-surface-alt">
                <tr>
                  {selection ? (
                    <th scope="col" className={`${TH_BASE} pl-4 pr-0`}>
                      <input
                        type="checkbox"
                        aria-label={selection.selectAllLabel ?? 'Seleccionar todos'}
                        className="size-4 accent-primary"
                        disabled={selection.disabled || selectableRows.length === 0}
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected;
                        }}
                        onChange={(ev) => selection.onToggleAll(ev.target.checked)}
                      />
                    </th>
                  ) : null}
                  {columns.map((col) => {
                    const headerClass = [
                      TH_BASE,
                      col.align === 'right' ? 'text-right' : 'text-left',
                      col.headerClassName ?? '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    if (col.renderHeaderCell) {
                      return (
                        <React.Fragment key={col.key}>
                          {col.renderHeaderCell(headerClass)}
                        </React.Fragment>
                      );
                    }
                    const isSortable = Boolean(col.sortable && onSortChange);
                    const isActive = isSortable && sort?.key === col.key;
                    const ariaSort = !isSortable
                      ? undefined
                      : isActive
                        ? sort!.direction === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none';
                    const SortIcon = !isActive
                      ? ArrowUpDown
                      : sort!.direction === 'asc'
                        ? ArrowUp
                        : ArrowDown;

                    return (
                      <th
                        key={col.key}
                        scope="col"
                        aria-sort={ariaSort}
                        className={headerClass}
                      >
                        {isSortable ? (
                          <button
                            type="button"
                            onClick={() => onSortChange!(nextSortState(sort, col.key))}
                            className={[
                              'inline-flex max-w-full items-center gap-1 rounded px-1 -mx-1 min-h-9 -my-2.5 uppercase tracking-wider transition-colors hover:bg-border-subtle/70 hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                              col.align === 'right' ? 'flex-row-reverse' : '',
                              isActive ? 'text-primary' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          >
                            <span className="truncate">{col.headerNode ?? col.header}</span>
                            <SortIcon
                              className={['size-3.5 shrink-0', isActive ? 'opacity-100' : 'opacity-50'].join(' ')}
                              aria-hidden="true"
                            />
                          </button>
                        ) : (
                          col.headerNode ?? col.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const key = rowKey(row);
                  const selected = selection?.selectedIds.has(key) ?? false;
                  const selectable = selection
                    ? (selection.isRowSelectable?.(row) ?? true)
                    : false;
                  const clickable = Boolean(onRowClick);

                  return (
                    <tr
                      key={key}
                      {...rowProps?.(row)}
                      data-testid={rowTestId?.(row)}
                      onMouseEnter={onRowMouseEnter ? () => onRowMouseEnter(row) : undefined}
                      onClick={
                        clickable
                          ? (ev) => {
                              const target = ev.target as HTMLElement;
                              if (target.closest('input,a,button,select')) return;
                              onRowClick!(row);
                            }
                          : undefined
                      }
                      className={[
                        'transition-colors',
                        clickable ? 'cursor-pointer hover:bg-surface-alt/60' : '',
                        selected ? 'bg-primary-soft/50' : '',
                        rowClassName?.(row) ?? '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {selection ? (
                        <td className={`${TD_BASE} pl-4 pr-0`}>
                          {selectable ? (
                            <input
                              type="checkbox"
                              className="size-4 accent-primary"
                              disabled={selection.disabled}
                              aria-label={
                                selection.selectRowLabel?.(row) ?? `Seleccionar ${key}`
                              }
                              checked={selected}
                              onChange={(ev) => selection.onToggleRow(key, ev.target.checked)}
                            />
                          ) : null}
                        </td>
                      ) : null}
                      {columns.map((col) => {
                        const Cell = col.rowHeader ? 'th' : 'td';
                        return (
                          <Cell
                            key={col.key}
                            scope={col.rowHeader ? 'row' : undefined}
                            className={[
                              TD_BASE,
                              col.rowHeader ? 'font-normal' : '',
                              col.align === 'right' ? 'text-right' : 'text-left',
                              col.cellClassName ?? '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          >
                            {col.cell(row)}
                          </Cell>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export const TABLE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export interface DataTablePaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  pageSizeOptions?: readonly number[];
  itemLabel?: string;
}

export const PAGER_BUTTON =
  'inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface px-2.5 font-semibold text-text-main transition-colors hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

export function pageRangeLabel(page: number, pageSize: number, total: number, itemLabel: string) {
  if (total === 0) return `0 ${itemLabel}`;
  const safePage = Math.min(Math.max(1, page), Math.ceil(total / Math.max(1, pageSize)));
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);
  return `Mostrando ${start}–${end} de ${total} ${itemLabel}`;
}

/** The footer look of every table: what is shown on the left, its controls on the right. */
export function DataTableFooter({
  summary,
  children,
  ...nav
}: React.HTMLAttributes<HTMLElement> & { summary: ReactNode; 'data-testid'?: string }) {
  return (
    <nav
      aria-label="Paginación"
      {...nav}
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-alt/40 px-4 py-2.5 text-xs text-text-muted"
    >
      {summary}
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </nav>
  );
}

export function DataTablePagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = TABLE_PAGE_SIZE_OPTIONS,
  itemLabel = 'registros',
}: DataTablePaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);

  const options = pageSizeOptions.includes(pageSize)
    ? pageSizeOptions
    : [...pageSizeOptions, pageSize].sort((a, b) => a - b);

  return (
    <DataTableFooter
      data-testid="data-table-pagination"
      summary={
        <span className="tabular-nums">{pageRangeLabel(page, pageSize, total, itemLabel)}</span>
      }
    >
      <label className="inline-flex items-center gap-2">
        <span>Por página</span>
        <select
          aria-label="Registros por página"
          data-testid="data-table-page-size"
          value={pageSize}
          onChange={(ev) => onPageSizeChange(Number(ev.target.value))}
          className="h-11 sm:h-9 rounded-md border border-border-subtle bg-surface px-2 text-xs font-medium text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {options.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          className={`${PAGER_BUTTON} h-11 sm:h-9`}
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
          <span>Anterior</span>
        </button>
        <span className="px-1.5 tabular-nums font-medium text-text-main">
          {safePage} / {totalPages}
        </span>
        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          className={`${PAGER_BUTTON} h-11 sm:h-9`}
        >
          <span>Siguiente</span>
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </DataTableFooter>
  );
}
