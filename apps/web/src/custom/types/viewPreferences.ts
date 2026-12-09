// ---------------------------------------------------------------------------
// src/custom/types/viewPreferences.ts
//
// Type-only module that mirrors the backend view_preferences wire shape
// (PR2a apply #737). PR3b consumes this on both the server (viewPreferencesClient)
// and the client (useViewPreferences hook).
//
// Spec #744 §4.2 (ViewPreferenceDTO shape) is normative. We keep this file
// Zod-free: the backend already validates the wire shape and surfaces Zod 422
// envelopes; the frontend trusts the backend as the contract source of truth.
//
// REQ-FE-VIEW-001 (on-mount GET), REQ-FE-VIEW-002 (PATCH with If-Match),
// REQ-FE-VIEW-003 (POST auto-create).
// ---------------------------------------------------------------------------

import type { ViewDto } from '@vantegrate/api-types';

/** Sort key on a column. Wire format mirrors the backend `SortKeySchema`. */
export interface SortKeyDTO {
  field: string;
  direction: 'asc' | 'desc';
}

/** Filter clause on a column. `value` is `unknown` because operators encode
 *  different payload types (string, number, tuple, array). */
export interface FilterClauseDTO {
  field: string;
  /**
   * URL/panel form uses a `__` prefix (`__like`, `__eq`). The views API
   * stores the bare form (`like`, `eq`) — convert with `toViewWireFilters`
   * / `toViewFilterTree` before POST/PATCH.
   */
  operator: string;
  value: unknown;
}

/**
 * View filters as the Rust API stores and returns them: always the tree
 * `{ logic, clauses }`; groups nest at most one level (backend rule).
 */
export interface ViewFilterTreeNode {
  logic: 'and' | 'or';
  clauses: Array<ViewFilterTreeNode | FilterClauseDTO>;
}

/** What helpers may still receive from the UI layer: a flat AND list or a tree. */
export type ViewFiltersStored = FilterClauseDTO[] | ViewFilterTreeNode;

function isLeaf(v: unknown): v is FilterClauseDTO {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o.field === 'string' && typeof o.operator === 'string' && !('clauses' in o) && !('logic' in o);
}

function isTree(v: unknown): v is ViewFilterTreeNode {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (o.logic !== 'and' && o.logic !== 'or') return false;
  if (!Array.isArray(o.clauses)) return false;
  return o.clauses.every((c) => isLeaf(c) || isTree(c));
}

/**
 * Flat UI list (implicit AND) or an existing tree -> the Rust tree.
 * Returns null for any shape that is neither (unknown shapes are rejected,
 * never guessed, so no data is silently dropped).
 */
export function filtersToTree(stored: unknown): ViewFilterTreeNode | null {
  if (Array.isArray(stored)) {
    return stored.every(isLeaf) ? { logic: 'and', clauses: [...stored] } : null;
  }
  return isTree(stored) ? stored : null;
}

/**
 * Tree -> flat list, only when the tree is a pure AND of leaves (nested AND
 * groups flatten losslessly). Any OR returns null: flattening would change
 * the meaning, callers must keep the tree (see `fromViewFilters`).
 */
export function treeToFlatFilters(tree: ViewFilterTreeNode): FilterClauseDTO[] | null {
  if (tree.logic !== 'and') return null;
  const out: FilterClauseDTO[] = [];
  for (const c of tree.clauses) {
    if (isLeaf(c)) out.push(c);
    else {
      const inner = treeToFlatFilters(c);
      if (!inner) return null;
      out.push(...inner);
    }
  }
  return out;
}

/** Strong ETag / `If-Match` value for a view `version` (Rust: `"<version>"`). */
export function viewEtag(version: number): string {
  return `"${version}"`;
}

/** Closed set of operators this frontend emits in URL filters.
 *  The backend `__null` operator has no UI surface in PR3b (REQ-FE-FILTER-*). */
export type FilterOperator =
  | '__eq'
  | '__like'
  | '__gt'
  | '__lt'
  | '__gte'
  | '__lte'
  | '__in'
  | '__between'
  | '__null';

/**
 * DTO of `/api/v1/objects/:apiName/views` (typeshare `ViewDto`, narrowed:
 * the generated type leaves columns/filters/sort/density as unknown/string).
 * `version` is the optimistic-concurrency token (`If-Match: "<version>"`).
 */
export type ViewPreferenceDTO = Omit<
  ViewDto,
  'columns' | 'filters' | 'sort' | 'density'
> & {
  columns: string[];
  filters: ViewFilterTreeNode;
  sort: SortKeyDTO[];
  density: 'comfortable' | 'compact';
};

/**
 * Shape of POST request body for `POST /api/objects/:apiName/views`.
 * The backend's input schema is strict — it rejects `pageSize` and
 * `isDefault` with 422 VIEW_VALUE_INVALID (Zod `unrecognized_keys`).
 * Both fields are server-managed: `pageSize` defaults server-side and
 * `isDefault` is auto-set on first create. The frontend only sends
 * content-bearing fields.
 */
export interface CreateViewPreferenceInput {
  columns: string[];
  /**
   * Always the tree; a flat UI list is wrapped with `filtersToTree`.
   */
  filters: ViewFilterTreeNode;
  sort: SortKeyDTO[];
  density?: 'comfortable' | 'compact';
}

/** Shape of PATCH request body for `PATCH /api/objects/:apiName/views/:id`.
 *  Same constraint as CreateViewPreferenceInput — `pageSize` and `isDefault`
 *  are server-managed.
 */
export interface PatchViewPreferenceInput {
  columns?: string[];
  filters?: ViewFilterTreeNode;
  sort?: SortKeyDTO[];
  density?: 'comfortable' | 'compact';
}

/** Closed union for the indicator status (REQ-FE-VIEW-004). */
export type ViewSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Banner variants for sticky error states (REQ-FE-VIEW-005). */
export type ViewBanner = 'forbidden';
