// ---------------------------------------------------------------------------
// src/custom/types/customObjects.ts
//
// Single source of truth for the custom-objects data-plane shapes.
// Mirrors bravik-back/src/modules/custom-objects/custom-objects.schema.ts
// and http/error-handler.ts error-envelope shape.
// ---------------------------------------------------------------------------

// --- Field kinds -----------------------------------------------------------

/** Discriminator for per-field rendering and validation strategies. */
export type FieldKind =
  | 'text'
  | 'number'
  | 'date'
  | 'boolean'
  | 'picklist'
  | 'lookup'
  | 'array'
  | 'image'
  | 'link';

// --- Object & field definitions -------------------------------------------

/** Mirrors custom-objects.schema.ts ObjectListQuerySchema output row. */
export interface ObjectDefinition {
  id: string;
  apiName: string; // stored form (REQ-CONV-001): bare for built-ins, __c-suffixed for customs
  isSystem: boolean;
  label: string;
  pluralLabel: string;
  description: string | null;
  isActive: boolean;
  version: number;
  createdAt: string; // ISO 8601
  updatedAt: string;
}

/** Mirrors custom-objects.schema.ts FieldListQuerySchema output row. */
export interface FieldDefinition {
  id: string;
  objectId: string;
  apiName: string; // stored form (REQ-CONV-001)
  label: string;
  kind: FieldKind;
  required: boolean;
  isUnique: boolean;
  defaultValue: unknown;
  config: unknown; // picklist options live here: { options: [{ value, label }, ...] }
  isIndexed: boolean;
  isActive: boolean;
  displayOrder: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

// --- Record shapes ---------------------------------------------------------

/** Single record returned by GET /api/objects/:apiName/records/:recordId or POST/PATCH. */
export interface RecordEnvelope<T = Record<string, unknown>> {
  id: string; // UUID
  objectId: string; // UUID of object_definitions row
  data: T; // base apiName keys (REQ-CONV-002)
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  createdBy: string;
  lastModifiedBy: string;
}

/**
 * Paginated list returned by GET /api/objects/:apiName/records.
 *
 * Discriminated union (PR3a): the cursor envelope (PR2b default) and the
 * legacy offset envelope (PR1 / `?legacy=offset`) share no `nextCursor`
 * vs `page` keys, so callers must narrow per mode. Use the `isCursorEnvelope`
 * / `isOffsetEnvelope` type guards for narrowing.
 */

/** Cursor-mode envelope (PR2b). Default when `?legacy=offset` is absent. */
export interface RecordListCursorEnvelope<T = Record<string, unknown>> {
  items: RecordEnvelope<T>[];
  nextCursor: string | null;
  pageSize: number;
  /** Opt-in via `?total=true`. */
  total?: number;
}

/** Legacy offset-mode envelope (PR1). Returned only when `?legacy=offset`. */
export interface RecordListOffsetEnvelope<T = Record<string, unknown>> {
  items: RecordEnvelope<T>[];
  total: number;
  page: number;
  pageSize: number;
}

export type RecordListEnvelope<T = Record<string, unknown>> =
  | RecordListCursorEnvelope<T>
  | RecordListOffsetEnvelope<T>;

export function isCursorEnvelope<T>(
  env: RecordListEnvelope<T>,
): env is RecordListCursorEnvelope<T> {
  return 'nextCursor' in env;
}

export function isOffsetEnvelope<T>(
  env: RecordListEnvelope<T>,
): env is RecordListOffsetEnvelope<T> {
  return 'page' in env;
}

// --- Error handling --------------------------------------------------------

/** Shape of the backend error envelope (http/error-handler.ts). */
interface BackendErrorEnvelope {
  statusCode: number;
  error: string;
  message: string;
  code: string;
  issues?: Array<{ path: string; message: string }>;
}

/**
 * Typed decoder over the backend's { statusCode, error, message, code, issues? } envelope.
 * Throw site is only in customObjectsFetch; UI consumers catch and dispatch by code.
 */
export class CustomObjectError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly issues?: unknown;

  constructor(statusCode: number, code: string, message: string, issues?: unknown) {
    super(message);
    this.name = 'CustomObjectError';
    this.statusCode = statusCode;
    this.code = code;
    this.issues = issues;
  }

  /** Factory: decode a raw backend error envelope into a CustomObjectError. */
  static fromBackend(envelope: BackendErrorEnvelope): CustomObjectError {
    return new CustomObjectError(
      envelope.statusCode,
      envelope.code,
      envelope.message,
      envelope.issues,
    );
  }
}

// --- Type-narrowing predicates (co-located for a flat import surface) ------

export const isObjectNotFound = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'OBJECT_NOT_FOUND';

export const isRecordNotFound = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'RECORD_NOT_FOUND';

export const isReservedField = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'RESERVED_FIELD';

export const isValidationError = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'VALIDATION_ERROR';

export const isPromotionPending = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'PROMOTED_COLUMN_PENDING';

export const isStockInsufficient = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'STOCK_INSUFFICIENT';

/** Backend rejected the sort key (e.g. `-createdAt` vs `-created_at`). */
export const isInvalidSortKey = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError &&
  (e.code === 'INVALID_SORT_KEY' ||
    /unknown sort key/i.test(e.message ?? ''));

/**
 * Cursor pagination rejected the sort because the field is not indexed
 * (`isIndexed: false`). Offset/legacy mode can still sort that column.
 */
export const isCursorUnstableSort = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'CURSOR_UNSTABLE_SORT';

// --- Constants -------------------------------------------------------------

/**
 * Keys the backend rejects on POST/PATCH with RESERVED_FIELD (HTTP 400).
 * Mirrors custom-objects.service.ts RESERVED_RECORD_KEYS set.
 * The client strips these as a first line of defense (backend is final guard).
 */
export const RESERVED_RECORD_KEYS = [
  'id',
  'object_id',
  'objectId',
  'created_by',
  'createdBy',
  'last_modified_by',
  'lastModifiedBy',
  'created_at',
  'createdAt',
  'updated_at',
  'updatedAt',
  'deleted_at',
  'deletedAt',
] as const;
