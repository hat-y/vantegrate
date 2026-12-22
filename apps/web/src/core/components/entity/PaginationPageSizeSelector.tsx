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
  const current = state.pageSize || defaultSize;
  // A size typed in the URL that is not a preset (pageSize=2) must still be
  // the selected option; otherwise the browser shows the first preset.
  const shown = options.includes(current)
    ? options
    : [...options, current].sort((a, b) => a - b);
  return (
    <label className="inline-flex items-center gap-2 text-xs text-text-muted">
      <span>Por página</span>
      <select
        data-testid="pagination-page-size"
        className="h-11 sm:h-9 rounded-md border border-border-subtle bg-surface px-2 text-xs font-medium text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        value={current}
        onChange={(e) => setters.setPageSize(Number(e.target.value))}
      >
        {shown.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
