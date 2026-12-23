// ---------------------------------------------------------------------------
// entityLabels.ts — metadata-driven display labels for generic Entity surfaces.
//
// All label resolution is derived from schema metadata (FieldDefinition,
// ObjectDefinition) or generic rules. No per-object key branching.
// REQ-GEN-009 compliant: zero occurrences of object-key literals.
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// A standard field comes with its Spanish label and hint in the schema answer.
// Only the line fields older tenants still store on an order, which are no
// longer standard, are translated here.
// ---------------------------------------------------------------------------

const RETIRED_FIELD_LABEL_ES: Record<string, string> = {
  productId: 'Producto',
  qty: 'Cantidad',
  Quantity: 'Cantidad',
};

// ---------------------------------------------------------------------------
// Object-level label info (what callers pass from schema metadata).
// ---------------------------------------------------------------------------

export interface ObjectLabelInfo {
  /** Singular display label from the schema (ObjectDefinition.label). */
  label?: string;
  /** Plural display label from the schema (ObjectDefinition.pluralLabel). */
  pluralLabel?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Derive a human-readable singular form from a camelCase apiName. */
function humanizeApiName(apiName: string): string {
  // Only insert spaces for camelCase transitions (lowercase→UPPERCASE).
  const result = apiName.replace(/([a-z])([A-Z])/g, '$1 $2');
  if (result !== apiName) {
    // camelCase detected — capitalize first letter
    return result.charAt(0).toUpperCase() + result.slice(1);
  }
  // Already PascalCase or single word — just ensure first letter is uppercase
  return apiName.charAt(0).toUpperCase() + apiName.slice(1);
}

/** True when the schema label looks auto-generated from the apiName. */
function isAutoLabel(label: string, apiName: string): boolean {
  if (label === apiName) return true;
  const autoLabel = humanizeApiName(apiName);
  if (label === autoLabel) return true;
  // For lookup fields the schema label is often the first word of the
  // auto-generated form (e.g. apiName with 'Id' suffix → the first word).
  const firstWord = autoLabel.split(' ')[0];
  return label === firstWord;
}

// ---------------------------------------------------------------------------
// Generic pluralization (no per-object rules)
// ---------------------------------------------------------------------------

/** Generic Spanish pluralization. */
function applySpanishPlural(word: string): string {
  if (!word) return word;
  const last = word[word.length - 1].toLowerCase();
  if (last === 'z') return word.slice(0, -1) + 'ces';
  if (/[aeiouáéíóú]$/i.test(word)) return word + 's';
  return word + 'es';
}

/**
 * Best-effort singular from a Spanish plural label (Pedidos → Pedido).
 * Used when the schema has pluralLabel but a missing/English auto singular.
 */
function singularFromSpanishPlural(plural: string): string | null {
  const p = plural.trim();
  if (!p) return null;
  if (/ces$/i.test(p) && p.length > 3) return p.slice(0, -3) + 'z';
  if (/[aeiouáéíóú]s$/i.test(p) && p.length > 2) return p.slice(0, -1);
  if (/es$/i.test(p) && p.length > 3) return p.slice(0, -2);
  return null;
}

function lowerFirst(word: string): string {
  if (!word) return word;
  return word.charAt(0).toLowerCase() + word.slice(1);
}

/** Generic English pluralization. */
function applyEnglishPlural(word: string): string {
  if (!word) return word;
  if (/(?:ss|sh|ch|x|z)$/i.test(word)) return word + 'es';
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

// ---------------------------------------------------------------------------
// Public API — field labels
// ---------------------------------------------------------------------------

/**
 * Label of a field in list / form / detail: the schema's, unless it is the
 * auto-generated one of a retired order field.
 */
export function displayFieldLabel(
  field: Pick<FieldDefinition, 'apiName' | 'label'>,
): string {
  const mapped = RETIRED_FIELD_LABEL_ES[field.apiName];
  return mapped && isAutoLabel(field.label, field.apiName) ? mapped : field.label;
}

// ---------------------------------------------------------------------------
// Public API — object labels (metadata-driven)
// ---------------------------------------------------------------------------

/**
 * Spanish singular label for an object.
 *
 * Uses `schema.label` when available; derives from `apiName` otherwise.
 * Returned value is lowercased-first (suitable for inline use in sentences).
 */
export function singularLabelEs(apiName: string, schema?: ObjectLabelInfo): string {
  const rawLabel = schema?.label?.trim();
  if (rawLabel && !isAutoLabel(rawLabel, apiName)) {
    return lowerFirst(rawLabel);
  }
  if (schema?.pluralLabel) {
    const fromPlural = singularFromSpanishPlural(schema.pluralLabel);
    if (fromPlural) return lowerFirst(fromPlural);
  }
  if (rawLabel) return lowerFirst(rawLabel);
  return lowerFirst(humanizeApiName(apiName));
}

/**
 * Spanish plural label for an object.
 *
 * Uses `schema.pluralLabel` when available; otherwise applies generic
 * Spanish pluralization to the singular form.
 */
export function pluralLabelEs(apiName: string, schema?: ObjectLabelInfo): string {
  if (schema?.pluralLabel) return schema.pluralLabel;
  const singular = schema?.label ?? humanizeApiName(apiName);
  return applySpanishPlural(singular);
}

/**
 * English singular label for an object.
 *
 * Uses `schema.label` when available; derives from `apiName` otherwise.
 */
export function englishSingularLabel(
  apiName: string,
  schema?: ObjectLabelInfo,
): string {
  return schema?.label ?? humanizeApiName(apiName);
}

/**
 * English plural label for an object.
 *
 * Uses `schema.pluralLabel` when available; otherwise applies generic
 * English pluralization to the singular form.
 */
export function englishPluralLabel(
  apiName: string,
  schema?: ObjectLabelInfo,
): string {
  if (schema?.pluralLabel) return schema.pluralLabel;
  const singular = schema?.label ?? humanizeApiName(apiName);
  return applyEnglishPlural(singular);
}
