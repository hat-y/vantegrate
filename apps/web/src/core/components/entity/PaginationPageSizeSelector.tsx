// ---------------------------------------------------------------------------
// PaginationPageSizeSelector.tsx — Client child of Pagination.
//
// Renders a <select> with the page size options and writes the new value
// to the URL via the useListViewState hook (REQ-FE-PAGE-001 / -005).
// ---------------------------------------------------------------------------

'use client';

import { useListViewState } from '@/core/lib/registry/useListViewState';

export interface PaginationPageSizeSelectorProps {
  objectApiName: string;
  options?: number[];
  defaultSize?: number;
}

const DEFAULT_OPTIONS = [10, 20, 50, 100] as const;

export default function PaginationPageSizeSelector({
  objectApiName,
  options = [...DEFAULT_OPTIONS],
  defaultSize = 20,
}: PaginationPageSizeSelectorProps) {
  const [state, setters] = useListViewState(objectApiName);
  return (
    <label className="inline-flex items-center gap-2 text-xs text-text-muted">
      <span>Por página</span>
      <select
        data-testid="pagination-page-size"
        className="rounded-md border border-border-subtle bg-surface px-2 py-1 text-xs text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        value={state.pageSize || defaultSize}
        onChange={(e) => setters.setPageSize(Number(e.target.value))}
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
