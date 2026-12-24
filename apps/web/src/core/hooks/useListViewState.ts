// ---------------------------------------------------------------------------
// useListViewState — client hook that makes the URL the single source of
// truth for the EntityList view controls (PR3a + PR3b).
//
// PR3a exposes the `sort` / `page` / `pageSize` / `mode` slice.
// PR3b extends it with `filters` / `columns` / `q` / `viewId` /
// `viewVersion`. The hook reads the URL via `useSearchParams` and writes
// via `router.replace()` (NEVER `router.push()` per OQ-3).
//
// REQ-FE-URL-001 (URL is the source of truth).
// REQ-FE-SORT-001..004 (sort cycle, aria-sort, replace, shift+click).
// REQ-FE-PAGE-002..005 (page navigation, mode-aware).
// REQ-FE-FILTER-001..005 (filter URL round-tripping).
// REQ-FE-COL-003 / REQ-FE-COL-005 (column CSV in URL).
// REQ-FE-SEARCH-001 (`?q=` writes to URL).
//
// This hook is a Client hook — it must be called from a `'use client'`
// component. Server-side URL parsing (e.g. for the Pagination RSC) reads
// `searchParams` from the page props directly; this hook exists for the
// interactive widgets (SortableHeader, PaginationPageSizeSelector,
// FilterPanel, ColumnPicker).
// ---------------------------------------------------------------------------

'use client';

import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  DEFAULT_COLUMNS_CAP,
  DEFAULT_PAGE_SIZE,
  cycleSortKey,
  dropAllFilters,
  dropFiltersForField,
  filterParamKey,
  filterValueToString,
  parseColumns,
  parseFilterLogicParam,
  parseFilters,
  parseMode,
  parsePage,
  parsePageSize,
  parseQ,
  parseSort,
  serializeSort,
  type FilterClause,
  type ListViewMode,
  type SortKey,
} from '@/core/lib/listParams';
import { EDITED, addressOf, effectiveParams, isLinkedVisit } from '@/core/lib/listView';
import { useSavedView } from './useSavedView';

export * from '@/core/lib/listParams';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface ListViewState {
  sort: SortKey[];
  page: number;
  pageSize: number;
  mode: ListViewMode;
  /** Parsed from `?filter[<apiName>__<op>]=<value>` (PR3b). */
  filters: FilterClause[];
  /**
   * Parsed from `?filterLogic=AND(1,OR(2,3))`. Null when absent or when the
   * feature flag is off (UI never writes it).
   */
  filterLogic: string | null;
  /** Parsed from `?fields=<csv>` (PR3b). `Name` is always present. */
  columns: string[];
  /** Parsed from `?q=<value>` (PR3b). */
  q: string;
  /** Server-resolved view id (PR3b); flows through props, not URL. */
  viewId: string | null;
  /** Server-resolved view `version` (Rust ETag); sent as `If-Match: "<version>"`. */
  viewVersion: number | null;
}

export interface ListViewStateSetters {
  setSort: (next: SortKey[]) => void;
  cycleSort: (fieldApiName: string, shiftKey: boolean) => void;
  setPage: (nextPage: number) => void;
  setPageSize: (nextSize: number) => void;
  /** PR3b: write a single filter clause. Empties the value to remove the key. */
  setFilter: (apiName: string, operator: string, value: string | null) => void;
  /**
   * Replace the whole filter slice in one URL write. The filter panel applies
   * every criterion at once, so a per-clause setter would race on a stale `sp`
   * snapshot and drop all but the last write.
   *
   * `filterLogic` is written when non-null/non-empty; otherwise the param is
   * removed (implicit AND). Callers that only change leaves (chips) should
   * pass `null` so a stale OR formula cannot cite missing ordinals.
   */
  setFilters: (next: FilterClause[], filterLogic?: string | null) => void;
  /** PR3b: remove ALL filter clauses for a given field. */
  clearFieldFilters: (apiName: string) => void;
  /** PR3b: write the column CSV. Preserves `Name` if missing. */
  setColumns: (next: string[]) => void;
  /** PR3b: write `?q=<trimmed>`; removes the param when empty after trim. */
  setQ: (next: string) => void;
  /** PR3b: drop every filter and `q` in a single URL write. */
  clearAll: () => void;
}

/** Sorting, resizing and choosing columns leave the page where it is. */
const STAY = { scroll: false };

// ─── Hook ───────────────────────────────────────────────────────────────────

/**
 * Returns the current list view state parsed from the URL and a set of
 * setters that write back via `router.replace()`.
 *
 * NOTE: The returned state is intentionally a derived view of the URL — the
 * hook never stores it in React state. This guarantees that refreshing the
 * page restores the exact same view (REQ-FE-URL-002).
 */
export function useListViewState(
  // The hook currently reads the URL globally; the parameter is kept for
  // future PR3b scoping (per-object view preferences) and is intentionally
  // unused today. Disable the lint rule until PR3b wires the scope.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _apiName: string,
): [ListViewState, ListViewStateSetters] {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const saved = useSavedView();
  const shown = useMemo(
    () => effectiveParams(new URLSearchParams(sp.toString()), saved),
    [sp, saved],
  );

  const state = useMemo<ListViewState>(
    () => ({
      sort: parseSort(shown.get('sort')),
      page: parsePage(shown.get('page')),
      pageSize: parsePageSize(shown),
      mode: parseMode(shown),
      filters: parseFilters(shown),
      filterLogic: parseFilterLogicParam(shown),
      columns: parseColumns(shown),
      q: parseQ(shown),
      viewId: null,
      viewVersion: null,
    }),
    [shown],
  );

  const writeUrl = useCallback(
    (nextShown: URLSearchParams, options?: { scroll: boolean }) => {
      // Skip no-ops: SearchInput debounce / callback-identity churn must not
      // replace+refresh the same URL in a loop (floods ?_rsc= GETs).
      if (nextShown.toString() === shown.toString()) return;
      const next = addressOf(nextShown, saved);
      // A link brings its own differences with the view: only the person's changes offer to save.
      if (isLinkedVisit(next)) next.set(EDITED, '1');
      const qs = next.toString();
      const href = qs ? `${pathname}?${qs}` : pathname;
      if (options) router.replace(href, options);
      else router.replace(href);
      // EntityList is an RSC: replace updates the URL for client hooks, but
      // the table payload can lag until refresh. Sort/filter/search all share
      // this path.
      router.refresh();
    },
    [router, pathname, shown, saved],
  );

  const setSort = useCallback(
    (next: SortKey[]) => {
      const params = new URLSearchParams(shown.toString());
      if (next.length === 0) {
        params.delete('sort');
      } else {
        params.set('sort', serializeSort(next));
      }
      // A new order or filter starts from the first page: a cursor belongs to the list it came from.
      params.delete('page');
      params.delete('cursor');
      writeUrl(params, STAY);
    },
    [shown, writeUrl],
  );

  const cycleSort = useCallback(
    (fieldApiName: string, shiftKey: boolean) => {
      setSort(cycleSortKey(state.sort, fieldApiName, shiftKey));
    },
    [state.sort, setSort],
  );

  const setPage = useCallback(
    (nextPage: number) => {
      const params = new URLSearchParams(shown.toString());
      if (nextPage <= 1) {
        params.delete('page');
      } else {
        params.set('page', String(nextPage));
      }
      writeUrl(params);
    },
    [shown, writeUrl],
  );

  const setPageSize = useCallback(
    (nextSize: number) => {
      const params = new URLSearchParams(shown.toString());
      // Page size write always resets to page 1 (REQ-FE-PAGE-001).
      params.delete('page');
      if (state.mode === 'cursor') {
        // Cursor mode: ?limit only.
        if (nextSize === DEFAULT_PAGE_SIZE) {
          params.delete('limit');
        } else {
          params.set('limit', String(nextSize));
        }
        params.delete('pageSize');
      } else {
        // Legacy mode: ?pageSize only.
        if (nextSize === DEFAULT_PAGE_SIZE) {
          params.delete('pageSize');
        } else {
          params.set('pageSize', String(nextSize));
        }
        params.delete('limit');
      }
      writeUrl(params, STAY);
    },
    [shown, state.mode, writeUrl],
  );

  const setFilter = useCallback(
    (apiName: string, operator: string, value: string | null) => {
      const params = new URLSearchParams(shown.toString());
      // Always drop the field's existing entries — the new write replaces
      // any previous operator for that field (multi-operator UI is out of
      // scope for PR3b per design #748 §6).
      dropFiltersForField(params, apiName);
      if (value !== null && value !== '') {
        params.set(filterParamKey(apiName, operator), filterValueToString(value));
      }
      params.delete('filterLogic');
      params.delete('page'); // filter change resets pagination
      params.delete('cursor');
      writeUrl(params);
    },
    [shown, writeUrl],
  );

  const setFilters = useCallback(
    (next: FilterClause[], filterLogic: string | null = null) => {
      const params = new URLSearchParams(shown.toString());
      dropAllFilters(params);
      for (const clause of next) {
        const value = filterValueToString(clause.value);
        if (value === '') continue;
        params.set(filterParamKey(clause.field, clause.operator), value);
      }
      const logic = filterLogic?.trim() ?? '';
      if (logic) params.set('filterLogic', logic);
      else params.delete('filterLogic');
      params.delete('page');
      params.delete('cursor');
      writeUrl(params);
    },
    [shown, writeUrl],
  );

  // Also drop filterLogic when wiping a single field — ordinals would shift.
  const clearFieldFilters = useCallback(
    (apiName: string) => {
      const params = new URLSearchParams(shown.toString());
      dropFiltersForField(params, apiName);
      params.delete('filterLogic');
      params.delete('page');
      params.delete('cursor');
      writeUrl(params);
    },
    [shown, writeUrl],
  );

  const setColumns = useCallback(
    (next: string[]) => {
      const params = new URLSearchParams(shown.toString());
      const sanitized = next
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, DEFAULT_COLUMNS_CAP);
      // Name is always present (REQ-FE-COL-005).
      const finalList = sanitized.includes('Name')
        ? sanitized
        : ['Name', ...sanitized].slice(0, DEFAULT_COLUMNS_CAP);
      if (finalList.length <= 1 && finalList[0] === 'Name') {
        params.delete('fields');
      } else {
        params.set('fields', finalList.join(','));
      }
      writeUrl(params, STAY);
    },
    [shown, writeUrl],
  );

  const setQ = useCallback(
    (next: string) => {
      const params = new URLSearchParams(shown.toString());
      const trimmed = next.trim();
      if (trimmed.length === 0) {
        params.delete('q');
      } else {
        params.set('q', trimmed);
      }
      params.delete('page');
      params.delete('cursor');
      writeUrl(params);
    },
    [shown, writeUrl],
  );

  /**
   * Drop every filter, clear `q`, and reset to page 1 in a single URL write.
   * Used by the toolbar's "Limpiar todo" button. Atomic so concurrent
   * setters cannot race on a stale `sp` snapshot.
   */
  const clearAll = useCallback(() => {
    const params = new URLSearchParams(shown.toString());
    dropAllFilters(params);
    params.delete('filterLogic');
    params.delete('q');
    params.delete('page');
    params.delete('cursor');
    writeUrl(params);
  }, [shown, writeUrl]);

  return [
    state,
    {
      setSort,
      cycleSort,
      setPage,
      setPageSize,
      setFilter,
      setFilters,
      clearFieldFilters,
      setColumns,
      setQ,
      clearAll,
    },
  ];
}
