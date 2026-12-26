// ---------------------------------------------------------------------------
// customObjectsClient.ts — typed server-side client for the custom-objects
// data plane. Built on top of backServerFetch semantics — no proxy hop,
// because server-side code already has access to BACK_URL.
//
// Entry points: listRecords, getRecord, createRecord, patchRecord,
// softDeleteRecord, restoreRecord.
// ---------------------------------------------------------------------------

import { cache } from 'react';
import { createLimiter, REFERENCE_CONCURRENCY } from './concurrency';
import { lookupIssueText, recordName } from './registry/lookupNames';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import { redirect } from 'next/navigation';
import { BackendError } from '@/core/lib/errors/userError';
import { backServerFetch } from '@/core/lib/backServerFetch';
import {
  getSqlOrder,
  isSqlOrderApiName,
  patchSqlOrder,
  runSqlOrderAction,
  sqlOrderToEnvelope,
} from '@/core/lib/registry/sqlOrders';
import {
  buildSqlOrderCreateBody,
  orderName,
  sqlOrderStatusTransitionPath,
  type SqlOrder,
} from '@/core/lib/registry/sqlOrderHelpers';
import {
  promoteLookupLikeFields,
  resolveLookupTarget,
} from '@/core/lib/registry/lookupTarget';
import { collectRecordFieldValues } from '@/core/lib/registry/relatedListValues';
import {
  CustomObjectError,
  collectObjectPages,
  type FieldDefinition,
  type ObjectDefinition,
  type RecordEnvelope,
  type RecordListEnvelope,
} from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Reserved keys — mirrored from custom-objects.service.ts:693-708
// ---------------------------------------------------------------------------

const RESERVED_RECORD_KEYS = new Set([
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
]);

function stripReservedKeys(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    const canonical = k.endsWith('__c') ? k.slice(0, -3) : k;
    if (RESERVED_RECORD_KEYS.has(canonical) || RESERVED_RECORD_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Data key normalization — strips terminal __c from keys
// (mirrors payloadKeyForStoredApiName, record-key-mapper.ts:49-54)
// ---------------------------------------------------------------------------

function normalizeDataKeys(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    const normalized = k.endsWith('__c') ? k.slice(0, -3) : k;
    out[normalized] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------------

function tryDecodeBackendError(err: unknown): CustomObjectError | null {
  return err instanceof BackendError && err.body
    ? CustomObjectError.fromProblem(err.status, err.body)
    : null;
}

/**
 * Rust `RecordDto` -> `RecordEnvelope`. FLS (S28): `data` only holds the readable fields and can be
 * empty, so a missing or null `data` is `{}`. Rust omits `deletedAt` / `ownerId` /
 * `lastModifiedBy` when empty and has no `createdBy` (the owner is the closest member), so the
 * envelope fills `deletedAt: null`, `createdBy: ownerId` and `lastModifiedBy` with ''.
 */
function toEnvelope<T>(raw: RecordEnvelope<T>): RecordEnvelope<T> {
  const data = raw.data !== null && typeof raw.data === 'object' ? raw.data : ({} as T);
  return {
    ...raw,
    data,
    deletedAt: raw.deletedAt ?? null,
    createdBy: raw.createdBy ?? raw.ownerId ?? '',
    lastModifiedBy: raw.lastModifiedBy ?? '',
  };
}

function toListEnvelope<T>(raw: RecordListEnvelope<T>): RecordListEnvelope<T> {
  const items = Array.isArray(raw?.items) ? raw.items.map((r) => toEnvelope<T>(r)) : [];
  return { ...raw, items };
}

// ---------------------------------------------------------------------------
// Internal fetch — reuses backServerFetch for cookie → Bearer / no-store
// ---------------------------------------------------------------------------

/**
 * Backend 401 UNAUTHORIZED means the session cookie is missing or the JWT
 * no longer verifies (expired, rotated secret, cookie from another local
 * app on localhost). Bounce through logout so the stale cookie is cleared
 * before /login — a bare redirect to /login loops when the cookie is still
 * present (see app layout).
 */
function redirectToReauth(err: CustomObjectError): never {
  if (err.statusCode === 401 || err.code === 'UNAUTHORIZED') {
    redirect('/api/auth/logout');
  }
  throw err;
}

async function customObjectsFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await backServerFetch<T>(path, init);
  } catch (err: unknown) {
    if (err instanceof CustomObjectError) redirectToReauth(err);
    const decoded = tryDecodeBackendError(err);
    if (decoded) redirectToReauth(decoded);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Query builder for listRecords
// ---------------------------------------------------------------------------

/** The query of the records list as the API reads it; the export takes the same one. */
export function buildListQuery(input: {
  page?: number;
  pageSize?: number;
  limit?: number;
  cursor?: string;
  legacy?: 'offset';
  total?: boolean;
  q?: string;
  filter?: Record<string, unknown>;
  /** Lisp-like `AND(1,OR(2,3))`. Honored by back when FEATURE_FILTER_TREE_ENABLED. */
  filterLogic?: string;
  sort?: string[];
  /** Recycle Bin: the soft-deleted rows (always the offset envelope, D66). */
  deleted?: boolean;
  /** Product list only: the ones at or under their minimum. */
  lowStock?: boolean;
  /** Order list only: the orders with a line of this product. */
  productId?: string;
}): string {
  const qs = new URLSearchParams();
  // Mode dispatch (PR2b D3 / PR3a D1):
  //   - When `legacy: 'offset'` is set, emit the PR1 envelope (?page + ?pageSize).
  //   - Otherwise (default) emit the PR2b cursor envelope (?limit + ?cursor).
  //   - `?q=` is emitted regardless of mode when non-empty; the backend
  //     ignores it in legacy mode (Design D1).
  const hasQuery = !!input.q && input.q.trim().length > 0;
  // S32: offset is the default (Rust supports both, D31). The cursor page is used when a cursor is
  // given (legacy + cursor is a 400) or when `q` is set without an explicit mode, because the Rust
  // offset envelope ignores `q`.
  const offset =
    input.deleted === true ||
    input.legacy === 'offset' ||
    (input.cursor === undefined && !hasQuery);
  if (offset) {
    const page = input.page ?? 1;
    const pageSize = input.pageSize ?? input.limit;
    qs.set('page', String(page));
    if (pageSize) qs.set('pageSize', String(pageSize));
    qs.set('legacy', 'offset');
  } else {
    if (input.limit ?? input.pageSize) qs.set('limit', String(input.limit ?? input.pageSize));
    if (input.cursor) qs.set('cursor', input.cursor);
    if (input.total) qs.set('total', 'true');
  }
  for (const [k, v] of Object.entries(input.filter ?? {})) {
    const bare = k.replace(/__c(?=__\w+|$)/g, ''); // strip __c before operator or at end
    qs.append(`filter[${bare}]`, String(v));
  }
  if (input.filterLogic && input.filterLogic.trim()) {
    qs.set('filterLogic', input.filterLogic.trim());
  }
  if (input.sort && input.sort.length > 0) qs.set('sort', input.sort.join(','));
  if (input.q && input.q.trim().length > 0) qs.set('q', input.q.trim());
  if (input.deleted === true) qs.set('deleted', 'true');
  if (input.lowStock === true) qs.set('lowStock', 'true');
  if (input.productId) qs.set('productId', input.productId);
  return qs.toString();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function listRecords<T = Record<string, unknown>>(input: {
  apiName: string;
  page?: number;
  pageSize?: number;
  limit?: number;
  cursor?: string;
  legacy?: 'offset';
  total?: boolean;
  q?: string;
  filter?: Record<string, unknown>;
  filterLogic?: string;
  sort?: string[];
  /** Recycle Bin (D66): list the soft-deleted rows; needs the `delete` capability. */
  deleted?: boolean;
  lowStock?: boolean;
  productId?: string;
}): Promise<RecordListEnvelope<T>> {
  // Orders list as plain records on the generic route (lines come with GET / actions).
  const qs = buildListQuery(input);
  const path = `/objects/${input.apiName}/records${qs ? `?${qs}` : ''}`;
  const listed = toListEnvelope(await customObjectsFetch<RecordListEnvelope<T>>(path));
  if (!isSqlOrderApiName(input.apiName)) return listed;
  // The readable order number is the display column, whatever `Name` the order stores.
  return {
    ...listed,
    items: listed.items.map((row) => ({
      ...row,
      data: { ...row.data, Name: orderName(row.data as Record<string, unknown>) },
    })),
  };
}

/**
 * How many records the list holds for a question, counted by the server: one row is asked for and
 * only the total is read. `null` when the answer does not say it.
 */
export async function countRecords(input: {
  apiName: string;
  q?: string;
  filter?: Record<string, unknown>;
  filterLogic?: string;
  lowStock?: boolean;
  productId?: string;
}): Promise<number | null> {
  // With a search only the cursor page applies it, and it counts when asked.
  const qs = buildListQuery(
    input.q?.trim() ? { ...input, limit: 1, total: true } : { ...input, pageSize: 1 },
  );
  const answer = await customObjectsFetch<{ total?: unknown }>(`/objects/${input.apiName}/records?${qs}`);
  return typeof answer.total === 'number' ? answer.total : null;
}

export async function getRecord<T = Record<string, unknown>>(input: {
  apiName: string;
  recordId: string;
}): Promise<RecordEnvelope<T>> {
  if (isSqlOrderApiName(input.apiName)) {
    return getSqlOrder(input.recordId) as Promise<RecordEnvelope<T>>;
  }
  const path = `/objects/${input.apiName}/records/${input.recordId}`;
  return toEnvelope(await customObjectsFetch<RecordEnvelope<T>>(path));
}

export async function createRecord<T = Record<string, unknown>>(input: {
  apiName: string;
  data: Record<string, unknown>;
}): Promise<RecordEnvelope<T>> {
  const normalized = normalizeDataKeys(input.data);
  const stripped = stripReservedKeys(normalized);
  if (isSqlOrderApiName(input.apiName)) {
    // The Rust Order object has a required `Name`: forward the form's value next to the
    // customer/notes/lines that buildSqlOrderCreateBody keeps (it drops everything else).
    const body = buildSqlOrderCreateBody(stripped);
    const name = typeof stripped.Name === 'string' ? stripped.Name.trim() : '';
    const created = await customObjectsFetch<SqlOrder>('/objects/Order/records', {
      method: 'POST',
      body: JSON.stringify(name ? { ...body, data: { Name: name, ...body.data } } : body),
    });
    return sqlOrderToEnvelope(created) as RecordEnvelope<T>;
  }
  const path = `/objects/${input.apiName}/records`;
  return toEnvelope(
    await customObjectsFetch<RecordEnvelope<T>>(path, {
      method: 'POST',
      body: JSON.stringify({ data: stripped }),
    }),
  );
}

export async function patchRecord<T = Record<string, unknown>>(input: {
  apiName: string;
  recordId: string;
  data: Record<string, unknown>;
}): Promise<RecordEnvelope<T>> {
  const normalized = normalizeDataKeys(input.data);
  const stripped = stripReservedKeys(normalized);
  if (Object.keys(stripped).length === 0) {
    throw new CustomObjectError(400, 'EMPTY_PATCH', 'No hay campos para actualizar.');
  }
  if (isSqlOrderApiName(input.apiName)) {
    // Status is read-only on PATCH (READ_ONLY_FIELD): a status change is an action, alone.
    if ('status' in stripped) {
      const nextStatus = stripped.status;
      const extra = Object.keys(stripped).filter((key) => key !== 'status');
      if (typeof nextStatus !== 'string' || !nextStatus.trim() || extra.length > 0) {
        throw new CustomObjectError(
          400,
          'VALIDATION',
          extra.length > 0
            ? 'En un pedido, el estado se cambia desde la barra de arriba.'
            : 'El pedido necesita un estado válido.',
        );
      }
      const path = sqlOrderStatusTransitionPath(input.recordId, nextStatus);
      const action = path.slice(path.lastIndexOf('/') + 1) as Parameters<typeof runSqlOrderAction>[1];
      return sqlOrderToEnvelope(
        await runSqlOrderAction(input.recordId, action),
      ) as RecordEnvelope<T>;
    }
    return patchSqlOrder(input.recordId, stripped) as Promise<RecordEnvelope<T>>;
  }
  const path = `/objects/${input.apiName}/records/${input.recordId}`;
  return toEnvelope(
    await customObjectsFetch<RecordEnvelope<T>>(path, {
      method: 'PATCH',
      body: JSON.stringify({ data: stripped }),
    }),
  );
}

export async function softDeleteRecord(input: {
  apiName: string;
  recordId: string;
}): Promise<void> {
  const path = `/objects/${input.apiName}/records/${input.recordId}/delete`;
  try {
    await backServerFetch<unknown>(path, { method: 'POST' });
  } catch (err: unknown) {
    if (err instanceof Error) {
      const decoded = tryDecodeBackendError(err);
      if (decoded) throw decoded;
    }
    throw err;
  }
}

export async function restoreRecord(input: {
  apiName: string;
  recordId: string;
}): Promise<void> {
  const path = `/objects/${input.apiName}/records/${input.recordId}/restore`;
  try {
    await backServerFetch<unknown>(path, { method: 'POST' });
  } catch (err: unknown) {
    if (err instanceof Error) {
      const decoded = tryDecodeBackendError(err);
      if (decoded) throw decoded;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Schema discovery (server-only)
// ---------------------------------------------------------------------------

/** Closed set of valid field kinds for client-side validation. */
const VALID_FIELD_KINDS = new Set(['text', 'number', 'date', 'boolean', 'picklist', 'lookup', 'array', 'image', 'link']);

/** Unwrap an object-list payload while retaining support for legacy flat arrays. */
function unwrapItems(raw: unknown, label: string): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { items?: unknown[] };
    if (Array.isArray(obj.items)) return obj.items;
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `${label}: expected an array or {items: array}`,
  );
}

/** Unwrap a schema payload while retaining support for legacy flat arrays. */
function unwrapSchemaFields(raw: unknown, label: string, apiName: string): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { fields?: { items?: unknown[] } };
    if (obj.fields && Array.isArray(obj.fields.items)) return obj.fields.items;
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `${label}(${apiName}): expected an array or {fields: {items: array}}`,
  );
}

/**
 * Thin, Zod-free validator for ObjectDefinition[] payloads (REQ-GEN-002, REQ-GEN-008d).
 * Throws CustomObjectError with code SCHEMA_VALIDATION on the first mismatch.
 */
function validateObjectList(raw: unknown): asserts raw is ObjectDefinition[] {
  if (!Array.isArray(raw)) {
    throw new CustomObjectError(
      502,
      'SCHEMA_VALIDATION',
      'listObjects: expected an array',
    );
  }
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listObjects[${i}]: expected object, got ${typeof item}`,
      );
    }
    if (typeof (item as Record<string, unknown>).apiName !== 'string') {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listObjects[${i}]: missing or invalid apiName`,
      );
    }
  }
}

/**
 * Thin, Zod-free validator for FieldDefinition[] payloads (REQ-GEN-002, REQ-GEN-008d).
 * Throws CustomObjectError with code SCHEMA_VALIDATION on the first mismatch.
 */
function validateFieldList(raw: unknown, apiName: string): asserts raw is FieldDefinition[] {
  if (!Array.isArray(raw)) {
    throw new CustomObjectError(
      502,
      'SCHEMA_VALIDATION',
      `listFields(${apiName}): expected an array`,
    );
  }
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listFields(${apiName})[${i}]: expected object, got ${typeof item}`,
      );
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.apiName !== 'string') {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listFields(${apiName})[${i}]: missing or invalid apiName`,
      );
    }
    if (typeof rec.kind !== 'string' || !VALID_FIELD_KINDS.has(rec.kind)) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listFields(${apiName})[${i}]: missing or invalid kind`,
      );
    }
  }
}

/**
 * List all custom objects known to the backend (REQ-GEN-001).
 * Server-only; uses the BFF proxy.
 */
export async function listObjects(): Promise<ObjectDefinition[]> {
  // Rust caps pageSize at 100: follow the pages so no object is missing from discovery.
  const raw = await collectObjectPages((page) =>
    customObjectsFetch<unknown>(`/objects?pageSize=100&page=${page}`),
  );
  const items = unwrapItems(raw, 'listObjects');
  validateObjectList(items);
  return items;
}

/**
 * List all fields for a given custom object (REQ-GEN-001).
 * Server-only; uses the BFF proxy.
 * Deduped per request via React.cache so parallel callers (list + detail)
 * share one schema round-trip.
 * @param apiName — stored-form apiName of the custom object (e.g. 'Order').
 */
export const listFields = cache(async function listFields(
  apiName: string,
): Promise<FieldDefinition[]> {
  const raw = await customObjectsFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/schema`,
  );
  const items = unwrapSchemaFields(raw, 'listFields', apiName);
  validateFieldList(items, apiName);
  let objects: ObjectDefinition[] = [];
  try {
    objects = await listObjects();
  } catch {
    objects = [];
  }
  return promoteLookupLikeFields(items, objects);
});

// ---------------------------------------------------------------------------
// Lookup option hydration (slice 3 of feat/entity-form-prod-readiness)
//
// getLookupOptions wraps listRecords to provide the option list used by the
// LookupField widget. The widget is the renderer for `kind: 'lookup'` fields
// in EntityForm; it needs a static list of (value, label) pairs to render a
// combobox. The list is computed server-side and streamed down as a prop.
// ---------------------------------------------------------------------------

/**
 * Return up to N options for a lookup target object, sorted by label.
 * Server-side only — wraps listRecords. Returns [] on error so a missing
 * list never breaks the form render.
 */
export async function getLookupOptions(
  targetApiName: string,
  limit?: number,
): Promise<Array<{ value: string; label: string }>> {
  try {
    const pageSize = limit ?? 50;
    // getLookupOptions was designed for offset pagination; pass
    // `legacy: 'offset'` explicitly so the backend emits the PR1
    // envelope (the cursor envelope's `nextCursor` is not useful for
    // a dropdown option list).
    const result = await listRecords({
      apiName: targetApiName,
      page: 1,
      pageSize,
      legacy: 'offset',
      sort: ['-createdAt'],
    });
    const items = Array.isArray(result?.items) ? result.items : [];
    return items.map((record) => ({
      value: record.id,
      label: recordName(record),
    }));
  } catch {
    return [];
  }
}

/**
 * Hydrate lookup combobox options for every lookup field (and for stale
 * `*Id` text FKs whose target object exists), and ensure any IDs already
 * present on `records` resolve to a display name (not a UUID).
 * The dropdown list is capped; specific record IDs are fetched individually
 * (once each, a few at a time) when missing from that page: the list has no
 * filter by id.
 */
export async function hydrateLookupFieldOptions(
  fields: ReadonlyArray<FieldDefinition>,
  records: ReadonlyArray<{ data?: Record<string, unknown> | null }> = [],
): Promise<Record<string, LookupOption[]>> {
  let knownApiNames: Set<string> | null = null;
  async function targetObjectExists(apiName: string): Promise<boolean> {
    if (!knownApiNames) {
      try {
        const objects = await listObjects();
        knownApiNames = new Set(objects.map((o) => o.apiName));
      } catch {
        knownApiNames = new Set();
      }
    }
    return knownApiNames.has(apiName);
  }

  const lookupTargets = new Map<string, string>();
  for (const field of fields) {
    const target = resolveLookupTarget(field);
    if (!target) continue;
    if (field.kind === 'lookup') {
      lookupTargets.set(field.apiName, target);
      continue;
    }
    // Stale seeds left Order FKs as kind=text. Treat *Id text fields as
    // lookups only when the resolved target object actually exists
    // (avoids promoting Product.familyId → "Family" when Family is absent).
    if (
      (field.kind === 'text' || field.kind === 'number') &&
      field.apiName.endsWith('Id') &&
      field.apiName.length > 2 &&
      (await targetObjectExists(target))
    ) {
      lookupTargets.set(field.apiName, target);
    }
  }
  if (lookupTargets.size === 0) return {};

  const uniqueTargets = Array.from(new Set(lookupTargets.values()));
  const fetched = await Promise.all(
    uniqueTargets.map(async (target) => {
      // The biggest page the API allows: every name in it is one request saved.
      const options = await getLookupOptions(target, 100);
      return [target, options] as const;
    }),
  );
  const optionsByTarget = new Map(
    fetched.map(([target, options]) => [
      target,
      new Map(options.map((o) => [o.value, o.label] as const)),
    ]),
  );

  // Ensure IDs on the current page resolve even when outside the top-N list.
  const missingByTarget = new Map<string, Set<string>>();
  for (const [fieldApiName, target] of lookupTargets) {
    const known = optionsByTarget.get(target) ?? new Map();
    for (const record of records) {
      for (const raw of collectRecordFieldValues(record, fieldApiName)) {
        if (raw == null || raw === '') continue;
        const id = String(raw);
        if (known.has(id)) continue;
        let set = missingByTarget.get(target);
        if (!set) {
          set = new Set();
          missingByTarget.set(target, set);
        }
        set.add(id);
      }
    }
  }

  const issues = new Map<string, string>();
  const limit = createLimiter(REFERENCE_CONCURRENCY);
  await Promise.all(
    Array.from(missingByTarget.entries()).map(async ([target, ids]) => {
      const known = optionsByTarget.get(target) ?? new Map();
      optionsByTarget.set(target, known);
      await Promise.all(
        Array.from(ids).map((id) => limit(async () => {
          try {
            const record = await getRecord({ apiName: target, recordId: id });
            known.set(id, recordName(record));
          } catch (err) {
            // No name: the option says why, so no screen ever falls back to the id.
            if (typeof (err as { digest?: unknown })?.digest === 'string') throw err;
            issues.set(`${target}:${id}`, lookupIssueText(err));
          }
        })),
      );
    }),
  );

  const out: Record<string, LookupOption[]> = {};
  for (const [fieldApiName, target] of lookupTargets) {
    const known = optionsByTarget.get(target) ?? new Map();
    const options: LookupOption[] = Array.from(known.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'es'));
    // Unresolved references of this field's target go last: not choices, only their text.
    for (const [key, label] of issues) {
      if (key.startsWith(`${target}:`)) {
        options.push({ value: key.slice(target.length + 1), label, unresolved: true });
      }
    }
    out[fieldApiName] = options;
  }
  return out;
}
