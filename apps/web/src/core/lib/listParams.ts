/**
 * The list view as an address says it: pure parsing and writing, for the server that renders the
 * list and the controls that change it.
 */

import type { FilterClauseDTO, SortKeyDTO } from '@/core/types/viewPreferences';

export type SortKey = SortKeyDTO;

export type FilterClause = FilterClauseDTO;

export type ListViewMode = 'cursor' | 'legacy';

const MAX_SORT_KEYS = 5;
export const DEFAULT_PAGE_SIZE = 20;
/** Far past any real list: a bigger number in an address is still a page past the end. */
export const LAST_ASKABLE_PAGE = 100_000;
export const DEFAULT_COLUMNS_CAP = 50;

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
export function filterValueToString(value: unknown): string {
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
export function dropAllFilters(params: URLSearchParams): void {
  for (const key of Array.from(params.keys())) {
    if (key.startsWith('filter[')) params.delete(key);
  }
}

/**
 * Remove every `?filter[<apiName>...]` entry from a URLSearchParams.
 */
export function dropFiltersForField(params: URLSearchParams, apiName: string): void {
  const prefix = `filter[${apiName}`;
  for (const key of Array.from(params.keys())) {
    if (key === `${prefix}]` || key.startsWith(`${prefix}__`)) {
      params.delete(key);
    }
  }
}
