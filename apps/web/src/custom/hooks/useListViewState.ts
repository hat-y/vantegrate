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
import type { FilterClauseDTO, SortKeyDTO } from '@/custom/types/viewPreferences';

// ─── Types ──────────────────────────────────────────────────────────────────

export type SortKey = SortKeyDTO;

export type FilterClause = FilterClauseDTO;

export type ListViewMode = 'cursor' | 'legacy';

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

const MAX_SORT_KEYS = 5;
const DEFAULT_PAGE_SIZE = 20;
const DEFAULT_COLUMNS_CAP = 50;

// ─── Pure helpers (exported for unit tests) ─────────────────────────────────

/**
 * Parse a `?sort=` CSV into a `SortKey[]`. The wire format is
 * `?sort=A,-B,C` — `-` prefix means desc, bare means asc. Up to
 * `MAX_SORT_KEYS` keys are kept; empty entries are dropped.
 */
export function parseSort(raw: string | null | undefined): SortKey[] {
  if (!raw) return [];
  const keys: SortKey[] = [];
  for (const piece of raw.split(',')) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    if (keys.length >= MAX_SORT_KEYS) break;
    if (trimmed.startsWith('-')) {
      keys.push({ field: trimmed.slice(1), direction: 'desc' });
    } else {
      keys.push({ field: trimmed, direction: 'asc' });
    }
  }
  return keys;
}

/** Serialize `SortKey[]` back to the `?sort=` CSV wire format. */
export function serializeSort(sort: SortKey[]): string {
  return sort
    .map((k) => (k.direction === 'desc' ? `-${k.field}` : k.field))
    .join(',');
}

/** Derive the page mode from the `?legacy=offset` URL marker. */
export function parseMode(searchParams: URLSearchParams): ListViewMode {
  return searchParams.get('legacy') === 'offset' ? 'legacy' : 'cursor';
}

/** Read the current page number from `?page=`. Defaults to 1. */
export function parsePage(raw: string | null | undefined): number {
  if (!raw) return 1;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return n;
}

/**
 * Read the page size: prefer `?limit=` (cursor), fall back to `?pageSize=`
 * (legacy), then DEFAULT_PAGE_SIZE. The backend caps at 100; the hook
 * doesn't clamp here so the server can return a clean error.
 */
export function parsePageSize(searchParams: URLSearchParams): number {
  const limit = searchParams.get('limit');
  if (limit !== null) {
    const n = parseInt(limit, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const pageSize = searchParams.get('pageSize');
  if (pageSize !== null) {
    const n = parseInt(pageSize, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return DEFAULT_PAGE_SIZE;
}

/**
 * Pure sort cycle. Behaves as documented in design #747 §6.1:
 *  - plain click on a different column: replace, starts at asc.
 *  - plain click on the same column: asc → desc → none → asc ...
 *  - shift+click: append a key (or cycle an existing one) and preserve the
 *    rest of the array.
 */
export function cycleSortKey(
  current: SortKey[],
  fieldApiName: string,
  shiftKey: boolean,
): SortKey[] {
  const existing = current.find((k) => k.field === fieldApiName);

  // Plain click on a different column: replace with asc.
  if (!shiftKey && (!existing || current.length !== 1 || current[0]!.field !== fieldApiName)) {
    // Either column not in the sort, or there are multiple keys (shift+clicked
    // before). Both cases: replace with asc.
    if (!shiftKey && (!existing || current.length > 1)) {
      return [{ field: fieldApiName, direction: 'asc' }];
    }
  }

  // Plain click on the active single column: cycle asc → desc → none.
  if (!shiftKey && existing) {
    if (existing.direction === 'asc') {
      return [{ field: fieldApiName, direction: 'desc' }];
    }
    if (existing.direction === 'desc') {
      return [];
    }
  }

  // Shift+click: append (or cycle) the key while preserving others.
  if (shiftKey) {
    if (!existing) {
      const next = [...current, { field: fieldApiName, direction: 'asc' as const }];
      return next.length > MAX_SORT_KEYS ? next.slice(0, MAX_SORT_KEYS) : next;
    }
    if (existing.direction === 'asc') {
      return current.map((k) =>
        k.field === fieldApiName ? { field: k.field, direction: 'desc' as const } : k,
      );
    }
    if (existing.direction === 'desc') {
      return current.filter((k) => k.field !== fieldApiName);
    }
  }

  // Fallback (should not be reached with valid inputs).
  return current;
}
    // ─── PR3b parsers (filters, columns, q) ──────────────────────────────────

    const KNOWN_OPERATORS = new Set([
      '__eq',
      '__like',
      '__gt',
      '__lt',
      '__gte',
      '__lte',
      '__in',
      '__between',
      '__null',
    ]);

    /**
     * Parse every `?filter[<apiName>__<op>]=<value>` entry into FilterClause[].
     * Bare `?filter[<apiName>]=<value>` is treated as `__eq` (legacy equality).
     * Iteration order is the URLSearchParams insertion order — that order is
     * the 1-based ordinal space for `?filterLogic=`.
     */
    export function parseFilters(sp: URLSearchParams): FilterClause[] {
      const out: FilterClause[] = [];
      for (const [key, value] of sp.entries()) {
        if (!key.startsWith('filter[') || !key.endsWith(']')) continue;
        const inner = key.slice('filter['.length, -1);
        if (!inner || !value) continue;
        const idx = inner.lastIndexOf('__');
        if (idx > 0) {
          const apiName = inner.slice(0, idx);
          const op = inner.slice(idx);
          if (KNOWN_OPERATORS.has(op)) {
            out.push({ field: apiName, operator: op, value });
            continue;
          }
        }
        out.push({ field: inner, operator: '__eq', value });
      }
      return out;
    }

    /** Read `?filterLogic=`. Empty → null. */
    export function parseFilterLogicParam(sp: URLSearchParams): string | null {
      const raw = sp.get('filterLogic');
      if (!raw) return null;
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    }

    /**
     * Read `?fields=<csv>`. Returns `[]` if absent. Caller is responsible
     * for injecting `Name` (the canonical identifier) downstream.
     */
    export function parseColumns(sp: URLSearchParams): string[] {
      const raw = sp.get('fields');
      if (!raw) return [];
      const parts = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return parts.slice(0, DEFAULT_COLUMNS_CAP);
    }

    /**
     * Read `?q=<value>`. Trims; returns `''` when empty.
     */
    export function parseQ(sp: URLSearchParams): string {
      const raw = sp.get('q');
      return raw ? raw.trim() : '';
    }

    /**
     * Coerce a write-side filter value to its URL-encoded string form.
     */
    function filterValueToString(value: unknown): string {
      if (Array.isArray(value)) return value.map(String).join(',');
      if (value === null || value === undefined) return '';
      return String(value);
    }

    /**
     * Build the `filter[...]` param key for a clause. The backend's
     * OPERATOR_SUFFIXES has no `eq` — equality is the implicit default and
     * travels as a bare `filter[apiName]`. Sending `filter[apiName__eq]`
     * returns 422 INVALID_FILTER_OPERATOR.
     */
    export function filterParamKey(apiName: string, operator: string): string {
      const isEq = operator === '__eq' || operator === 'eq' || operator === '';
      return `filter[${apiName}${isEq ? '' : operator}]`;
    }

    /** Remove every `?filter[...]` entry from a URLSearchParams. */
    function dropAllFilters(params: URLSearchParams): void {
      for (const key of Array.from(params.keys())) {
        if (key.startsWith('filter[')) params.delete(key);
      }
    }

    /**
     * Remove every `?filter[<apiName>...]` entry from a URLSearchParams.
     */
    function dropFiltersForField(params: URLSearchParams, apiName: string): void {
      const prefix = `filter[${apiName}`;
      for (const key of Array.from(params.keys())) {
        if (key === `${prefix}]` || key.startsWith(`${prefix}__`)) {
          params.delete(key);
        }
      }
    }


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

  const state = useMemo<ListViewState>(
    () => ({
      sort: parseSort(sp.get('sort')),
      page: parsePage(sp.get('page')),
      pageSize: parsePageSize(sp),
      mode: parseMode(sp),
      filters: parseFilters(sp),
      filterLogic: parseFilterLogicParam(sp),
      columns: parseColumns(sp),
      q: parseQ(sp),
      viewId: null,
      viewVersion: null,
    }),
    [sp],
  );

  const writeUrl = useCallback(
    (nextParams: URLSearchParams) => {
      const qs = nextParams.toString();
      const href = qs ? `${pathname}?${qs}` : pathname;
      const currentQs = sp.toString();
      const currentHref = currentQs ? `${pathname}?${currentQs}` : pathname;
      // Skip no-ops: SearchInput debounce / callback-identity churn must not
      // replace+refresh the same URL in a loop (floods ?_rsc= GETs).
      if (href === currentHref) return;
      router.replace(href);
      // EntityList is an RSC: replace updates the URL for client hooks, but
      // the table payload can lag until refresh. Sort/filter/search all share
      // this path.
      router.refresh();
    },
    [router, pathname, sp],
  );

  const setSort = useCallback(
    (next: SortKey[]) => {
      const params = new URLSearchParams(sp.toString());
      if (next.length === 0) {
        params.delete('sort');
      } else {
        params.set('sort', serializeSort(next));
      }
      // Any sort change resets to page 1 (REQ-FE-URL-001 scenario).
      params.delete('page');
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  const cycleSort = useCallback(
    (fieldApiName: string, shiftKey: boolean) => {
      setSort(cycleSortKey(state.sort, fieldApiName, shiftKey));
    },
    [state.sort, setSort],
  );

  const setPage = useCallback(
    (nextPage: number) => {
      const params = new URLSearchParams(sp.toString());
      if (nextPage <= 1) {
        params.delete('page');
      } else {
        params.set('page', String(nextPage));
      }
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  const setPageSize = useCallback(
    (nextSize: number) => {
      const params = new URLSearchParams(sp.toString());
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
      writeUrl(params);
    },
    [sp, state.mode, writeUrl],
  );

  const setFilter = useCallback(
    (apiName: string, operator: string, value: string | null) => {
      const params = new URLSearchParams(sp.toString());
      // Always drop the field's existing entries — the new write replaces
      // any previous operator for that field (multi-operator UI is out of
      // scope for PR3b per design #748 §6).
      dropFiltersForField(params, apiName);
      if (value !== null && value !== '') {
        params.set(filterParamKey(apiName, operator), filterValueToString(value));
      }
      params.delete('filterLogic');
      params.delete('page'); // filter change resets pagination
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  const setFilters = useCallback(
    (next: FilterClause[], filterLogic: string | null = null) => {
      const params = new URLSearchParams(sp.toString());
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
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  // Also drop filterLogic when wiping a single field — ordinals would shift.
  const clearFieldFilters = useCallback(
    (apiName: string) => {
      const params = new URLSearchParams(sp.toString());
      dropFiltersForField(params, apiName);
      params.delete('filterLogic');
      params.delete('page');
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  const setColumns = useCallback(
    (next: string[]) => {
      const params = new URLSearchParams(sp.toString());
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
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  const setQ = useCallback(
    (next: string) => {
      const params = new URLSearchParams(sp.toString());
      const trimmed = next.trim();
      if (trimmed.length === 0) {
        params.delete('q');
      } else {
        params.set('q', trimmed);
      }
      params.delete('page');
      writeUrl(params);
    },
    [sp, writeUrl],
  );

  /**
   * Drop every filter, clear `q`, and reset to page 1 in a single URL write.
   * Used by the toolbar's "Limpiar todo" button. Atomic so concurrent
   * setters cannot race on a stale `sp` snapshot.
   */
  const clearAll = useCallback(() => {
    const params = new URLSearchParams(sp.toString());
    dropAllFilters(params);
    params.delete('filterLogic');
    params.delete('q');
    params.delete('page');
    writeUrl(params);
  }, [sp, writeUrl]);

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
