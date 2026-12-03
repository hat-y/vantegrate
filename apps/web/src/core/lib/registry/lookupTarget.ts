// ---------------------------------------------------------------------------
// lookupTarget.ts — pure target-object resolver for `kind: 'lookup'` fields.
//
// Slice 3 of feat/entity-form-prod-readiness. The LookupField widget and the
// EntityScreen both need to know the apiName of the related object for a
// lookup field. The same rule lives in both places; this module is the single
// source of truth.
//
// Rules:
//   1. Honour `field.config.targetObjectKey` when it is a non-empty string
//      (front-facing key used by EntityScreen / LookupField).
//   2. Else honour `field.config.objectApiName` (backend LookupStrategy key).
//   3. Else, fall back to a deterministic suffix heuristic: the field
//      apiName ends with `Id` → strip the trailing `Id` and PascalCase the
//      remainder (e.g. "customerId" → "Customer", "productId" → "Product").
//   4. Else, return null. The caller is expected to surface a developer
//      warning (LookupField renders an UnsupportedFieldBadge; EntityScreen
//      silently skips the lookup hydration).
//
// Pure: no I/O, no server-only dependencies. Safe to import from both
// client components (LookupField) and server components (EntityScreen).
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/custom/types/customObjects';

function normalizeObjectKey(apiName: string): string {
  return apiName.trim().replace(/__c$/i, '').toLowerCase();
}

/**
 * Field apiNames whose Id-suffix heuristic would name a missing object.
 * Catalog `familyId` points at Category, not Family.
 */
const LOOKUP_FIELD_TARGETS: Record<string, string> = {
  familyId: 'Category',
};

/**
 * Demo/stale seeds sometimes stored FK fields (customerId, productId) as
 * kind=text. Relacionados and EntityList only treat kind=lookup as names.
 * Promote *Id text/number fields whose target object exists.
 */
export function promoteLookupLikeFields(
  fields: ReadonlyArray<FieldDefinition>,
  objects: ReadonlyArray<{ apiName: string; isActive?: boolean }>,
): FieldDefinition[] {
  const known = new Set<string>();
  for (const obj of objects) {
    if (obj.isActive === false) continue;
    known.add(normalizeObjectKey(obj.apiName));
  }
  if (known.size === 0) return [...fields];

  return fields.map((field) => {
    if (field.kind === 'lookup' || field.isActive === false) return field;
    if (field.kind !== 'text' && field.kind !== 'number') return field;
    if (!field.apiName.endsWith('Id') || field.apiName.length <= 2) return field;
    const target = resolveLookupTarget(field);
    if (!target || !known.has(normalizeObjectKey(target))) return field;
    const baseConfig =
      field.config && typeof field.config === 'object' && !Array.isArray(field.config)
        ? { ...(field.config as Record<string, unknown>) }
        : {};
    if (
      typeof baseConfig.objectApiName !== 'string' ||
      baseConfig.objectApiName.trim().length === 0
    ) {
      baseConfig.objectApiName = target;
    }
    return { ...field, kind: 'lookup', config: baseConfig };
  });
}

/**
 * True when this field is a relationship (lookup or stale *Id FK).
 * Relacionados / Detalles use this so every object behaves the same —
 * not only fields whose seed already marked kind=lookup.
 */
export function isRelationshipField(field: FieldDefinition): boolean {
  if (field.isActive === false) return false;
  if (resolveLookupTarget(field) == null) return false;
  if (field.kind === 'lookup') return true;
  if (field.kind !== 'text' && field.kind !== 'number') return false;
  return field.apiName.endsWith('Id') && field.apiName.length > 2;
}

export function resolveLookupTarget(field: FieldDefinition): string | null {
  const config = field.config as
    | { targetObjectKey?: unknown; objectApiName?: unknown }
    | undefined;
  if (config && typeof config.targetObjectKey === 'string') {
    const explicit = config.targetObjectKey.trim();
    if (explicit.length > 0) return explicit;
  }
  if (config && typeof config.objectApiName === 'string') {
    const backend = config.objectApiName.trim();
    if (backend.length > 0) return backend;
  }
  const aliased = LOOKUP_FIELD_TARGETS[field.apiName];
  if (aliased) return aliased;
  // Salesforce-style objects are PascalCase (Product, Customer). The field
  // apiName is camelCase (productId) — capitalize so listRecords hits the
  // real object when config.objectApiName was never set.
  if (field.apiName.endsWith('Id') && field.apiName.length > 2) {
    const base = field.apiName.slice(0, -2);
    return base.charAt(0).toUpperCase() + base.slice(1);
  }
  return null;
}
