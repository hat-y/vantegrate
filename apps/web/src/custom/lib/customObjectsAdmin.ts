// ---------------------------------------------------------------------------
// customObjectsAdmin.ts — server-side admin client for the custom-objects
// lifecycle (objects + fields).
//
// Mirrors customObjectsClient.ts shape but routes through the admin BFF
// `/api/admin/custom-objects/[...path]`, which in turn forwards to the
// backend `/api/admin/custom-objects/*` endpoints. The backend requires
// `requireAdmin`; the cookie is forwarded as Bearer by the BFF, so the
// only contract this file owns is the URL/method/JSON contract.
//
// All entries are server-only (`server-only` package would have been ideal,
// but keep the dependency surface minimal — these functions never run on the
// client because every callsite is a server action marked 'use server').
//
// Available entry points:
//   listAdminObjectsService
//   getAdminObjectByIdService
//   listAdminFieldsService
//   createFieldService         (POST /objects/:id/fields)
//   disableFieldService        (POST /objects/:id/fields/:fieldId/disable)
//   restoreFieldService        (POST /objects/:id/fields/:fieldId/restore)
//   disableObjectService       (POST /objects/:id/disable)
//   restoreObjectService       (POST /objects/:id/restore)
// ---------------------------------------------------------------------------

import { backServerFetch } from '@/core/lib/backServerFetch';
import {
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
    const obj = raw as { fields?: { items?: unknown[] } };
    if (obj.fields && Array.isArray(obj.fields.items)) return obj.fields.items;
  }
  throw new CustomObjectError(
    502,
    'SCHEMA_VALIDATION',
    `listAdminFields(${apiName}): expected an array or {fields: {items: array}}`,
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
  const match = err.message.match(/backend returned (\d+): (.+)/);
  if (!match) return null;
  try {
    const body = JSON.parse(match[2]);
    return CustomObjectError.fromBackend({
      statusCode: parseInt(match[1], 10),
      error: '',
      code: body.code ?? 'INTERNAL_ERROR',
      message: body.message ?? match[2],
      issues: body.issues,
    });
  } catch {
    return null;
  }
}

async function adminFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await backServerFetch<T>(path, init);
  } catch (err: unknown) {
    const decoded = tryDecodeAdminError(err);
    if (decoded) throw decoded;
    throw err;
  }
}

/** Admin list: returns ALL objects (active and inactive). */
export async function listAdminObjectsService(): Promise<ObjectDefinition[]> {
  const raw = await adminFetch<unknown>('/objects');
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
  const raw = await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/schema?includeInactive=true`,
  );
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
  const raw = await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/fields`,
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
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/fields/${encodeURIComponent(fieldId)}/disable`,
    { method: 'POST' },
  );
}

/** Restore a soft-disabled field. The backend sets isActive=true (idempotent: 409 FIELD_NOT_ACTIVE_DISABLED... actually returns null on conflict). */
export async function restoreFieldService(
  apiName: string,
  fieldId: string,
): Promise<void> {
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/fields/${encodeURIComponent(fieldId)}/restore`,
    { method: 'POST' },
  );
}

/** Disable a custom object. */
export async function disableObjectService(apiName: string): Promise<void> {
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/disable`,
    { method: 'POST' },
  );
}

/** Restore a disabled object. */
export async function restoreObjectService(apiName: string): Promise<void> {
  await adminFetch<unknown>(
    `/objects/${encodeURIComponent(apiName)}/restore`,
    { method: 'POST' },
  );
}
