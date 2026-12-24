/**
 * A saved view and the address of a list. What is shown is the address over the view: a part the
 * address says nothing about comes from the view, and one it speaks of (columns, filters, order,
 * page size) is the address's alone. Nothing here writes the view.
 */

import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';
import {
  DEFAULT_PAGE_SIZE,
  filterParamKey,
  parseColumns,
  parseFilterLogicParam,
  parseFilters,
  parsePageSize,
  serializeSort,
  type FilterClause,
} from './listParams';
import { fromViewFilters, isImplicitAndLogic, toViewFilterTree } from './filterLogic';

/** In the address of a visit by a link: the person changed something of it. */
export const EDITED = 'edited';

type StoredView = ViewPreferenceDTO;

/** A stored condition that can be asked; groups keep only such, and an empty group goes. */
function soundFilters(node: unknown): ViewPreferenceDTO['filters'] {
  const tree = Array.isArray(node) ? { logic: 'and', clauses: node } : (node as { logic?: unknown; clauses?: unknown } | null);
  const clauses = Array.isArray(tree?.clauses) ? tree.clauses : [];
  return {
    logic: tree?.logic === 'or' ? 'or' : 'and',
    clauses: clauses.flatMap((clause): ViewPreferenceDTO['filters']['clauses'] => {
      const leaf = clause as { field?: unknown; operator?: unknown; value?: unknown; clauses?: unknown } | null;
      if (!leaf || typeof leaf !== 'object') return [];
      if ('clauses' in leaf) {
        const group = soundFilters(leaf);
        return group.clauses.length > 0 ? [group] : [];
      }
      if (typeof leaf.field !== 'string' || typeof leaf.operator !== 'string') return [];
      if (leaf.operator !== 'null' && (leaf.value === undefined || leaf.value === null)) return [];
      return [{ field: leaf.field, operator: leaf.operator, value: leaf.value }];
    }),
  };
}

/** The stored row with only what can be shown and asked: a broken one never breaks its list. */
function sound(row: StoredView): StoredView {
  const list = <T,>(value: T[] | unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
  return {
    ...row,
    columns: list<string>(row.columns).filter((c) => typeof c === 'string'),
    sort: list<StoredView['sort'][number]>(row.sort).filter((k) => typeof k?.field === 'string'),
    filters: soundFilters(row.filters),
  };
}

/**
 * What a stored view does. One a person saved applies whole. One written by the screen of before,
 * on its own, keeps giving its columns and nothing else (filters and order would hide records
 * nobody asked to hide); with the name as its only column it gives nothing.
 */
export function appliedView(row: StoredView | null): { view: StoredView | null; columns: string[] } {
  if (!row) return { view: null, columns: [] };
  const read = sound(row);
  if (read.savedByPerson) return { view: read, columns: read.columns };
  return { view: null, columns: read.columns.some((c) => c !== 'Name') ? read.columns : [] };
}

/** The order by the units of one product is of that visit: no view may hold it. */
const storedSort = (params: URLSearchParams) =>
  (params.get('sort') ?? '')
    .split(',')
    .filter((key) => key && key.replace(/^-/, '') !== 'productQty')
    .join(',');

/** In the address: no filters, or no order, though the view has them. */
export const NONE = 'none';

/** A list reached by a link that says which records it shows: the view's filters are not added. */
export function isLinkedVisit(address: URLSearchParams): boolean {
  return address.get('from') === 'related' || address.has('productId') || address.get('lowStock') === '1';
}

const hasFilters = (params: URLSearchParams) => [...params.keys()].some((key) => key.startsWith('filter['));

/** The filters of the address are the ones shown, not the view's. */
export function speaksOfFilters(address: URLSearchParams): boolean {
  return (
    address.get('filters') === NONE || hasFilters(address) || address.has('filterLogic') || isLinkedVisit(address)
  );
}

const hasPageSize = (params: URLSearchParams) => params.has('limit') || params.has('pageSize');

/** The parameters that would show the same list to someone without a view. */
export function effectiveParams(address: URLSearchParams, view: ViewPreferenceDTO | null): URLSearchParams {
  const shown = new URLSearchParams(address);
  if (view) {
    if (!shown.has('fields') && view.columns.length > 0) shown.set('fields', view.columns.join(','));
    if (!shown.has('sort') && view.sort.length > 0) shown.set('sort', serializeSort(view.sort));
    if (view.pageSize !== DEFAULT_PAGE_SIZE && !hasPageSize(shown)) shown.set('pageSize', String(view.pageSize));
    if (!speaksOfFilters(address)) {
      const { clauses, filterLogic } = fromViewFilters(view.filters);
      for (const clause of clauses) {
        shown.append(filterParamKey(clause.field, clause.operator), String(clause.value));
      }
      if (filterLogic) shown.set('filterLogic', filterLogic);
    }
  }
  shown.delete('filters');
  if (shown.get('sort') === NONE) shown.delete('sort');
  return shown;
}

/** The address of `shown`: it says «none» where saying nothing would bring the view's back. */
export function addressOf(shown: URLSearchParams, view: ViewPreferenceDTO | null): URLSearchParams {
  const address = new URLSearchParams(shown);
  address.delete('filters');
  if (!view) return address;
  if (fromViewFilters(view.filters).clauses.length > 0 && !speaksOfFilters(address)) address.set('filters', NONE);
  if (view.sort.length > 0 && !address.has('sort')) address.set('sort', NONE);
  if (view.pageSize !== DEFAULT_PAGE_SIZE && !hasPageSize(address)) address.set('limit', String(DEFAULT_PAGE_SIZE));
  if (view.columns.length > 0 && !address.has('fields')) address.set('fields', 'Name');
  return address;
}

const nameFirst = (columns: string[]) => ['Name', ...columns.filter((c) => c !== 'Name')];

/** Conditions that mean the same, whatever order they were added in. */
function filtersKey(params: URLSearchParams): string {
  const leaves = parseFilters(params).map((c: FilterClause) => JSON.stringify([c.field, c.operator, String(c.value)]));
  const logic = parseFilterLogicParam(params);
  return isImplicitAndLogic(logic, leaves.length) ? leaves.sort().join() : `${logic}:${leaves.join()}`;
}

export interface ViewDifferences {
  columns: boolean;
  filters: boolean;
  sort: boolean;
  pageSize: boolean;
}

/** What is shown that the view (or, without one, the list as it starts) does not say. */
export function viewDifferences(
  shown: URLSearchParams,
  view: ViewPreferenceDTO | null,
  defaultColumns: string[],
): ViewDifferences {
  const saved = effectiveParams(new URLSearchParams(), view);
  const columns = (params: URLSearchParams) => {
    const named = parseColumns(params);
    return nameFirst(named.length > 0 ? named : defaultColumns).join();
  };
  return {
    columns: columns(shown) !== columns(saved),
    filters: filtersKey(shown) !== filtersKey(saved),
    sort: storedSort(shown) !== storedSort(saved),
    pageSize: parsePageSize(shown) !== parsePageSize(saved),
  };
}

/** What saving stores: the list as it is shown. Search and page are of the visit, not of a view. */
export function viewContent(shown: URLSearchParams, defaultColumns: string[]) {
  const named = parseColumns(shown);
  return {
    columns: nameFirst(named.length > 0 ? named : defaultColumns).slice(0, 50),
    filters: asTree(toViewFilterTree(parseFilters(shown), parseFilterLogicParam(shown))),
    sort: storedSort(shown)
      .split(',')
      .filter(Boolean)
      .map((key) =>
        key.startsWith('-')
          ? { field: key.slice(1), direction: 'desc' as const }
          : { field: key, direction: 'asc' as const },
      ),
    page_size: Math.min(100, Math.max(10, parsePageSize(shown))),
  };
}

function asTree(filters: ReturnType<typeof toViewFilterTree>) {
  return Array.isArray(filters) ? { logic: 'and' as const, clauses: filters } : filters;
}
