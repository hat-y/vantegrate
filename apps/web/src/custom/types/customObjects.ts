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
  /** `object/<permissionResource>` capability key (Rust, S21). */
  permissionResource?: string;
  /** Organization-wide default (Rust): `private` unless configured. */
  owd?: string;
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
  /**
   * Only on the discovery schema (Rust, S28): may the caller edit this field.
   * Fields the caller cannot read are ABSENT from the schema (fail-closed), so
   * UI code must never assume a field of the object exists.
   */
  editable?: boolean;
}

// --- Record shapes ---------------------------------------------------------

/**
 * Single record (Rust `RecordDto`, `@vantegrate/api-types`) returned by
 * GET /api/v1/objects/:apiName/records/:recordId or POST/PATCH.
 * `data` only holds the fields the caller may read (FLS, S28): a key can be
 * absent. The client fills `deletedAt` / `createdBy` / `lastModifiedBy` defaults.
 */
export interface RecordEnvelope<T = Record<string, unknown>> {
  id: string; // UUID
  objectId: string; // UUID of the object definition
  data: T; // base apiName keys (REQ-CONV-002); readable fields only
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** Rust `ownerId`; absent when the record has no owner. */
  ownerId?: string | null;
  /** Filled by the client from `ownerId` (Rust has no `createdBy`). */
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

  /**
   * Decode an RFC 9457 problem (Rust: `{status, title, detail, code, errors:[{pointer, detail}]}`)
   * or the legacy TS envelope (`{message, issues}`) from a failed backend call.
   * `errors[].pointer` (`/data/<field>`) becomes `issues[].path = <field>`.
   * Codes with a Spanish copy replace the English backend detail.
   */
  static fromProblem(status: number, body: unknown): CustomObjectError {
    const b = (body !== null && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const code = typeof b.code === 'string' ? b.code : 'INTERNAL_ERROR';
    const errors = Array.isArray(b.errors) ? (b.errors as Array<Record<string, unknown>>) : [];
    const issues: Array<{ path: string; message: string }> = Array.isArray(b.issues)
      ? (b.issues as Array<{ path: string; message: string }>)
      : errors
          .filter((e) => typeof e?.pointer === 'string')
          .map((e) => ({
            path: pointerToField(e.pointer as string),
            message: typeof e.detail === 'string' ? e.detail : '',
          }));
    const backendMessage =
      typeof b.message === 'string'
        ? b.message
        : typeof b.detail === 'string'
          ? b.detail
          : typeof b.title === 'string'
            ? b.title
            : 'Error';
    const message = spanishMessage(code, issues) ?? backendMessage;
    return new CustomObjectError(
      status,
      code,
      message,
      issues.length > 0 ? issues : undefined,
    );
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

/** `/data/a~1b` -> `a/b` (RFC 6901 unescape of the last member). */
function pointerToField(pointer: string): string {
  const last = pointer.split('/').filter(Boolean).slice(1).join('/') || pointer.replace(/^\//, '');
  return last.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Spanish copy for the Rust record-write codes (others keep the backend detail). */
function spanishMessage(
  code: string,
  issues: ReadonlyArray<{ path: string }>,
): string | null {
  const names = issues.map((i) => i.path).filter(Boolean);
  switch (code) {
    case 'READ_ONLY_FIELD':
      return names.length === 1
        ? `El campo ${names[0]} es de solo lectura y no se puede modificar.`
        : names.length > 1
          ? `Los campos ${names.join(', ')} son de solo lectura y no se pueden modificar.`
          : 'Este campo es de solo lectura y no se puede modificar.';
    case 'FIELD_PERMISSION':
      return names.length > 0
        ? `No tenés permiso para editar: ${names.join(', ')}.`
        : 'No tenés permiso para este campo.';
    case 'UNKNOWN_FIELD':
      return names.length > 0
        ? `El campo ${names.join(', ')} no existe o no tenés acceso a él.`
        : 'El campo no existe o no tenés acceso a él.';
    default:
      return null;
  }
}

/**
 * Collect every page of an object-list endpoint (`{items, total, page, pageSize}`; Rust caps
 * `pageSize` at 100) into one `{items}` payload. A payload that is not that shape (bare array,
 * no numeric `total`) is returned untouched so the caller's own validation judges it.
 */
export async function collectObjectPages(
  fetchPage: (page: number) => Promise<unknown>,
): Promise<unknown> {
  const out: unknown[] = [];
  for (let page = 1; page <= 1000; page++) {
    const raw = await fetchPage(page);
    const items = (raw as { items?: unknown } | null | undefined)?.items;
    if (!Array.isArray(items)) return raw;
    const total = (raw as { total?: unknown }).total;
    if (typeof total !== 'number') return raw;
    out.push(...items);
    if (items.length === 0 || out.length >= total) break;
  }
  return { items: out };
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

export const isReadOnlyField = (e: unknown): e is CustomObjectError =>
  e instanceof CustomObjectError && e.code === 'READ_ONLY_FIELD';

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
