'use client';

/**
 * A table inside a record: its own card, with the look of the platform's lists. Every table of a
 * record page goes in one, never inside another card.
 */

import { useId, type ReactNode } from 'react';
import type { DataTableSort } from '@/core/components/ui/DataTable';

export interface RecordSectionProps {
  title: string;
  /** What the title counts, as it is written; a number that is not known is «—». */
  count?: string | number;
  actions?: ReactNode;
  /** Search, filters and order, in the strip the lists have. */
  toolbar?: ReactNode;
  /** The strip only holds what a narrow section needs: a wide one has no strip. */
  toolbarNarrowOnly?: boolean;
  busy?: boolean;
  children: ReactNode;
  testId?: string;
  listKey?: string;
}

export default function RecordSection({
  title,
  count,
  actions,
  toolbar,
  toolbarNarrowOnly,
  busy,
  children,
  testId,
  listKey,
}: RecordSectionProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-record-section=""
      data-related-list-key={listKey}
      data-testid={testId}
      className="@container min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-card"
    >
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border-subtle px-4 py-2">
        <h2 className="min-w-0 font-display text-base font-semibold text-text-main">
          <span id={titleId}>{title}</span>
          {count === undefined ? null : (
            <span className="ml-2 font-sans text-sm font-normal tabular-nums text-text-muted">({count})</span>
          )}
        </h2>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {toolbar ? (
        <div
          className={`relative z-10 border-b border-border-subtle bg-surface-workspace px-4 py-3 ${
            toolbarNarrowOnly ? '@min-[640px]:hidden' : ''
          }`}
        >
          {toolbar}
        </div>
      ) : null}
      <div aria-busy={busy || undefined} className={busy ? 'opacity-60 motion-safe:transition-opacity' : undefined}>
        {children}
      </div>
    </section>
  );
}

/** What a section says instead of its table: nothing yet, nothing found, or what failed. */
export function SectionMessage({
  title,
  detail,
  action,
  alert,
  testId,
}: {
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
  alert?: boolean;
  testId?: string;
}) {
  return (
    <div
      role={alert ? 'alert' : undefined}
      data-testid={testId}
      className="flex flex-col items-center gap-1 px-4 py-10 text-center"
    >
      <p className={`text-base ${alert ? 'text-status-danger' : 'text-text-muted'}`}>{title}</p>
      {detail ? <p className="text-sm text-text-muted">{detail}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export const SECTION_BUTTON =
  'inline-flex min-h-11 items-center rounded-md border border-border-subtle bg-surface px-3 text-sm font-semibold text-text-main hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-9';

export const SECTION_CONTROL =
  'h-11 min-w-0 rounded-md border border-border-subtle bg-surface px-2.5 text-sm text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:h-9';

/** The rows that are on their way, at the height they will have. */
export function TableLoading({ label }: { label: string }) {
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      {[0, 1, 2].map((row) => (
        <div key={row} aria-hidden="true" className="flex min-h-11 items-center border-t border-border-subtle px-4 first:border-t-0">
          <span className="h-3 w-2/3 rounded-sm bg-surface-alt motion-safe:animate-pulse" />
        </div>
      ))}
    </div>
  );
}

/** The order of a table whose cards have no headers to press (narrow sections). */
export function SortSelect({
  columns,
  sort,
  onChange,
}: {
  columns: ReadonlyArray<{ key: string; header: string }>;
  sort: DataTableSort | null;
  onChange: (next: DataTableSort | null) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-text-muted @min-[640px]:hidden">
      <span className="shrink-0">Ordenar</span>
      <select
        className={`${SECTION_CONTROL} flex-1`}
        value={sort ? `${sort.direction}:${sort.key}` : ''}
        onChange={(event) => {
          const [direction, ...rest] = event.target.value.split(':');
          onChange(
            rest.length > 0 ? { key: rest.join(':'), direction: direction === 'desc' ? 'desc' : 'asc' } : null,
          );
        }}
      >
        <option value="">Sin ordenar</option>
        {columns.flatMap((column) =>
          (['asc', 'desc'] as const).map((direction) => (
            <option key={`${direction}:${column.key}`} value={`${direction}:${column.key}`}>
              {`${column.header}: ${direction === 'asc' ? 'ascendente' : 'descendente'}`}
            </option>
          )),
        )}
      </select>
    </label>
  );
}
