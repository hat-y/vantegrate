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
 * Stored view filters after the filter-tree backend: either a legacy flat
 * array or `{ logic, clauses }` (depth ≤ 2). Dual-read on GET.
 * Writes: flat array for implicit AND (works on legacy + tree backs);
 * tree only when filterLogic is OR/custom.
 */
export interface ViewFilterTreeNode {
  logic: 'and' | 'or';
  clauses: Array<ViewFilterTreeNode | FilterClauseDTO>;
}

export type ViewFiltersStored = FilterClauseDTO[] | ViewFilterTreeNode;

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

/** DTO returned by `GET /api/objects/:apiName/views` (and by POST/PATCH). */
export interface ViewPreferenceDTO {
  id: string;
  userId: string;
  objectApiName: string;
  columns: string[];
  filters: ViewFiltersStored;
  sort: SortKeyDTO[];
  density: 'comfortable' | 'compact';
  pageSize: number;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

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
   * Flat array for implicit AND (legacy-compatible); tree when OR/custom.
   * See `toViewFilterTree`. Dual-read on GET.
   */
  filters: ViewFiltersStored;
  sort: SortKeyDTO[];
  density?: 'comfortable' | 'compact';
}

/** Shape of PATCH request body for `PATCH /api/objects/:apiName/views/:id`.
 *  Same constraint as CreateViewPreferenceInput — `pageSize` and `isDefault`
 *  are server-managed.
 */
export interface PatchViewPreferenceInput {
  columns?: string[];
  filters?: ViewFiltersStored;
  sort?: SortKeyDTO[];
  density?: 'comfortable' | 'compact';
}

/** Closed union for the indicator status (REQ-FE-VIEW-004). */
export type ViewSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** Banner variants for sticky error states (REQ-FE-VIEW-005). */
export type ViewBanner = 'forbidden';
