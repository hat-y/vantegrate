// ---------------------------------------------------------------------------
// customObjectsAdmin.ts — server-side admin client for the custom-objects
// lifecycle (objects + fields).
//
// Calls the Rust admin API `/api/v1/admin/custom-objects/*` (backServerFetch
// adds `/api/v1`). Every route needs `setup:manage` (S23). Rust addresses
// objects and fields by UUID (`/objects/:id/fields/:fieldId/...`), so the
// services that take an apiName first resolve its id with
// `/objects/by-api-name/:apiName`. (`/api/v1/objects` is the data-plane
// discovery list and must not be used here.)
//
// All entries are server-only (`server-only` package would have been ideal,
// but keep the dependency surface minimal — these functions never run on the
// client because every callsite is a server action marked 'use server').
//
// Available entry points:
//   listAdminObjectsService
//   getAdminObjectByIdService
//   listAdminFieldsService     (GET  /objects/:id/fields, all fields)
//   createFieldService         (POST /objects/:id/fields)
//   disableFieldService        (POST /objects/:id/fields/:fieldId/disable)
//   restoreFieldService        (POST /objects/:id/fields/:fieldId/restore)
//   disableObjectService       (POST /objects/:id/disable)
//   restoreObjectService       (POST /objects/:id/restore)
// ---------------------------------------------------------------------------

import { backServerFetch } from '@/core/lib/backServerFetch';
import {
  collectObjectPages,
  CustomObjectError,
  type FieldDefinition,
  type ObjectDefinition,
} from '@/custom/types/customObjects';

/** Closed set of valid field kinds — mirror of the backend CreateFieldBodySchema enum. */
const VALID_FIELD_KINDS = new Set([
  'text',
  'number',
  'date',
  'boolean',
  'picklist',
  'lookup',
  'array',
  'image',
  'link',
]);

function unwrapAdminItems<T>(raw: unknown, label: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { items?: unknown[] };
    if (Array.isArray(obj.items)) return obj.items as T[];
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `${label}: expected an array or {items: array}`,
  );
}

function unwrapAdminFields(raw: unknown, apiName: string): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    // Rust admin `FieldList` is `{items, total}`; the schema form is kept for compatibility.
    const obj = raw as { items?: unknown[]; fields?: { items?: unknown[] } };
    if (Array.isArray(obj.items)) return obj.items;
    if (obj.fields && Array.isArray(obj.fields.items)) return obj.fields.items;
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `listAdminFields(${apiName}): expected an array or {items: array}`,
  );
}

function validateAdminObjectList(raw: unknown[]): ObjectDefinition[] {
  const out: ObjectDefinition[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listAdminObjects[${i}]: expected object`,
      );
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.apiName !== 'string') {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listAdminObjects[${i}]: missing or invalid apiName`,
      );
    }
    out.push(rec as unknown as ObjectDefinition);
  }
  return out;
}

function validateAdminFieldList(raw: unknown[], apiName: string): FieldDefinition[] {
  const out: FieldDefinition[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listAdminFields(${apiName})[${i}]: expected object`,
      );
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.apiName !== 'string') {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listAdminFields(${apiName})[${i}]: missing or invalid apiName`,
      );
    }
    if (typeof rec.kind !== 'string' || !VALID_FIELD_KINDS.has(rec.kind)) {
      throw new CustomObjectError(
        502,
        'SCHEMA_VALIDATION',
        `listAdminFields(${apiName})[${i}]: missing or invalid kind`,
      );
    }
    out.push(rec as unknown as FieldDefinition);
  }
  return out;
}

function tryDecodeAdminError(err: unknown): CustomObjectError | null {
  if (err instanceof CustomObjectError) return err;
  if (!(err instanceof Error)) return null;
  const match = err.message.match(/backend returned (\d+): ([\s\S]+)/);
  if (!match) return null;
  try {
    return CustomObjectError.fromProblem(parseInt(match[1], 10), JSON.parse(match[2]));
  } catch {
    return null;
  }
}

const ADMIN = '/admin/custom-objects';

async function adminFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await backServerFetch<T>(`${ADMIN}${path}`, init);
  } catch (err: unknown) {
    const decoded = tryDecodeAdminError(err);
    if (decoded) throw decoded;
    throw err;
  }
}

/** UUID of the object with that stored apiName (404 OBJECT_NOT_FOUND when unknown). */
async function resolveObjectId(apiName: string): Promise<string> {
  const object = await getAdminObjectByApiNameService(apiName);
  if (typeof object.id !== 'string' || object.id.length === 0) {
    throw new CustomObjectError(
      502,
      'SCHEMA_VALIDATION',
      `resolveObjectId(${apiName}): missing id`,
    );
  }
  return object.id;
}

/** Admin list: returns ALL objects (active and inactive). */
export async function listAdminObjectsService(): Promise<ObjectDefinition[]> {
  // Rust caps pageSize at 100; include inactive objects (admins restore them).
  const raw = await collectObjectPages((page) =>
    adminFetch<unknown>(`/objects?includeInactive=true&pageSize=100&page=${page}`),
  );
  const items = unwrapAdminItems<unknown>(raw, 'listAdminObjects');
  return validateAdminObjectList(items);
}

/** Admin fetch by stored apiName. */
export async function getAdminObjectByApiNameService(
  apiName: string,
): Promise<ObjectDefinition> {
  const raw = await adminFetch<unknown>(
    `/objects/by-api-name/${encodeURIComponent(apiName)}`,
  );
  if (typeof raw !== 'object' || raw === null) {
    throw new CustomObjectError(
      502,
      'SCHEMA_VALIDATION',
      `getAdminObjectByApiName(${apiName}): expected object`,
    );
  }
  return raw as ObjectDefinition;
}

/**
 * Admin list: returns ALL fields for an object (active and inactive). Active
 * filter is intentionally absent — admins need the disabled list to restore.
 */
export async function listAdminFieldsService(
  apiName: string,
): Promise<FieldDefinition[]> {
  const id = await resolveObjectId(apiName);
  const raw = await adminFetch<unknown>(`/objects/${encodeURIComponent(id)}/fields`);
  const items = unwrapAdminFields(raw, apiName);
  return validateAdminFieldList(items, apiName);
}

export interface CreateFieldInput {
  apiName: string;
  label: string;
  kind: string;
  required?: boolean;
  isUnique?: boolean;
  defaultValue?: unknown;
  config?: Record<string, unknown>;
  isIndexed?: boolean;
  displayOrder?: number;
}

/**
 * Create a new field on a custom object.
 *
 * Uses the ADMIN route (not the data plane). Admin authorizes the call.
 */
export async function createFieldService(
  apiName: string,
  input: CreateFieldInput,
): Promise<FieldDefinition> {
  const id = await resolveObjectId(apiName);
  const raw = await adminFetch<unknown>(
    `/objects/${encodeURIComponent(id)}/fields`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...input,
        required: input.required ?? false,
        isUnique: input.isUnique ?? false,
        isIndexed: input.isIndexed ?? false,
        displayOrder: input.displayOrder ?? 0,
        config: input.config ?? {},
      }),
    },
  );
  if (typeof raw !== 'object' || raw === null) {
    throw new CustomObjectError(
      502,
      'SCHEMA_VALIDATION',
      `createField(${apiName}): expected object`,
    );
  }
  return raw as FieldDefinition;
}

/** Disable an existing field. The backend sets isActive=false (idempotent: 409 FIELD_ALREADY_DISABLED). */
export async function disableFieldService(
  apiName: string,
  fieldId: string,
): Promise<void> {
  const id = await resolveObjectId(apiName);
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(id)}/fields/${encodeURIComponent(fieldId)}/disable`,
    { method: 'POST' },
  );
}

/** Restore a soft-disabled field. The backend sets isActive=true (idempotent: 409 FIELD_NOT_ACTIVE_DISABLED... actually returns null on conflict). */
export async function restoreFieldService(
  apiName: string,
  fieldId: string,
): Promise<void> {
  const id = await resolveObjectId(apiName);
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(id)}/fields/${encodeURIComponent(fieldId)}/restore`,
    { method: 'POST' },
  );
}

/** Disable a custom object. */
export async function disableObjectService(apiName: string): Promise<void> {
  const id = await resolveObjectId(apiName);
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(id)}/disable`,
    { method: 'POST' },
  );
}

/** Restore a disabled object. */
export async function restoreObjectService(apiName: string): Promise<void> {
  const id = await resolveObjectId(apiName);
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(id)}/restore`,
    { method: 'POST' },
  );
}
