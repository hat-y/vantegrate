'use client';

import type { ReactNode } from 'react';
import EmptyState from '@/core/components/ui/EmptyState';

export interface ResponsiveTableColumn<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  priority?: 'show' | 'hide';
  className?: string;
}

interface ResponsiveTableProps<T> {
  rows: T[];
  columns: ResponsiveTableColumn<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  emptyLabel: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  ariaLabel: string;
  selectedRowKey?: string | null;
  minWidthClass?: string;
}

export default function ResponsiveTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  emptyLabel,
  emptyDescription,
  emptyAction,
  ariaLabel,
  selectedRowKey,
  minWidthClass = 'sm:min-w-[640px]',
}: ResponsiveTableProps<T>) {
  if (rows.length === 0) {
    return <EmptyState title={emptyLabel} description={emptyDescription} action={emptyAction} />;
  }

  const visibleColumns = columns.filter((col) => col.priority !== 'hide');

  return (
    <div className="@container bg-surface border border-border-subtle rounded-lg shadow-sm overflow-hidden">
      {/* Desktop table view (hidden on narrow containers) */}
      <div className="hidden @[640px]:block overflow-x-auto">
        <div className={minWidthClass}>
          <table className="w-full" role="table" aria-label={ariaLabel}>
            <thead>
              <tr className="border-b border-border-subtle">
                {columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    className={`px-4 py-3 text-xs font-semibold text-text-muted uppercase tracking-wide whitespace-nowrap ${
                      col.align === 'right' ? 'text-right' : 'text-left'
                    } ${col.className ?? ''}`}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const key = rowKey(row);
                const selected = selectedRowKey != null && key === selectedRowKey;
                const clickable = !!onRowClick;

                return (
                  <tr
                    key={key}
                    onClick={clickable ? () => onRowClick!(row) : undefined}
                    className={`border-b border-border-subtle last:border-b-0 transition-colors ${
                      selected
                        ? 'bg-primary/10'
                        : clickable
                          ? 'hover:bg-surface-alt cursor-pointer'
                          : ''
                    }`}
                    aria-selected={selected || undefined}
                  >
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        className={`px-4 py-3 text-sm whitespace-nowrap ${
                          col.align === 'right' ? 'text-right' : 'text-left'
                        } ${col.className ?? ''}`}
                      >
                        {col.cell(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile stacked cards (shown on narrow containers) */}
      <div
        role="listbox"
        aria-label={ariaLabel}
        className="@[640px]:hidden divide-y divide-border-subtle"
      >
        {rows.map((row) => {
          const key = rowKey(row);
          const selected = selectedRowKey != null && key === selectedRowKey;
          const clickable = !!onRowClick;

          return (
            <div
              key={key}
              role="option"
              onClick={clickable ? () => onRowClick!(row) : undefined}
              className={`px-4 py-3 space-y-2 transition-colors ${
                selected
                  ? 'bg-primary/10'
                  : clickable
                    ? 'hover:bg-surface-alt cursor-pointer'
                    : ''
              }`}
              aria-selected={selected}
            >
              {visibleColumns.map((col) => (
                <div key={col.key} className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-text-muted uppercase tracking-wide">
                    {col.header}
                  </span>
                  <span className="text-sm text-text-main text-right">{col.cell(row)}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
