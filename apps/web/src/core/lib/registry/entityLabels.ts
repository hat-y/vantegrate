// ---------------------------------------------------------------------------
// entityLabels.ts — metadata-driven display labels for generic Entity surfaces.
//
// All label resolution is derived from schema metadata (FieldDefinition,
// ObjectDefinition) or generic rules. No per-object key branching.
// REQ-GEN-009 compliant: zero occurrences of object-key literals.
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Field-level Spanish overrides keyed by field apiName (metadata-driven).
// These are generic field-name translations, never per-object.
// ---------------------------------------------------------------------------

const FIELD_LABEL_ES: Record<string, string> = {
  Name: 'Nombre',
  name: 'Nombre',
  Email: 'Email',
  email: 'Email',
  phone: 'Teléfono',
  Phone: 'Teléfono',
  identificacion: 'Identificación',
  direccion: 'Dirección',
  status: 'Estado',
  Status: 'Estado',
  notas: 'Notas',
  notes: 'Notas',
  Notes: 'Notas',
  sku: 'SKU',
  SKU: 'SKU',
  // Catalog taxonomy — Operate glossary wins over seed Spanish that still
  // reads as jargon (Familia / Subcategoría / Descripción corta|larga).
  familyId: 'Categoría',
  subcategory: 'Tipo',
  shortDescription: 'Resumen',
  longDescription: 'Detalle',
  priceCents: 'Precio',
  currency: 'Moneda',
  stock: 'Stock',
  minStock: 'Stock mínimo',
  imageKeys: 'Imágenes',
  customerId: 'Cliente',
  productId: 'Producto',
  qty: 'Cantidad',
  Quantity: 'Cantidad',
};

/**
 * apiNames whose FIELD_LABEL_ES entry always wins — even when the schema
 * already has a Spanish label. Used for clarify passes that replace
 * misleading localized copy without waiting on a seed migration.
 */
const FIELD_LABEL_FORCE_ES = new Set([
  'familyId',
  'subcategory',
  'shortDescription',
  'longDescription',
]);

/** Short helper under the control; answers “what is this for?” once. */
const FIELD_HINT_ES: Record<string, string> = {
  familyId: 'Grupo del catálogo (ej. Inalámbricas).',
  subcategory: 'Opcional. Afina dentro de la categoría (ej. Taladros).',
  shortDescription: 'Una línea para listados y búsqueda.',
  longDescription: 'Texto completo de la ficha del producto.',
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
 * Human label for a field in list / form / detail. Prefers the Spanish
 * override when the schema label appears to be an auto-generated English
 * default, or when the apiName is in the force-clarify set.
 */
export function displayFieldLabel(
  field: Pick<FieldDefinition, 'apiName' | 'label'>,
): string {
  const mapped = FIELD_LABEL_ES[field.apiName];
  if (!mapped) return field.label;
  if (
    FIELD_LABEL_FORCE_ES.has(field.apiName) ||
    isAutoLabel(field.label, field.apiName)
  ) {
    return mapped;
  }
  return field.label;
}

/** Resolve a raw apiName (e.g. validation path) to a display label. */
export function displayFieldLabelForApiName(apiName: string): string {
  return FIELD_LABEL_ES[apiName] ?? apiName;
}

/**
 * Optional helper under a form control. Returns null when no clarify
 * hint is registered for this apiName.
 */
export function displayFieldHint(apiName: string): string | null {
  return FIELD_HINT_ES[apiName] ?? null;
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
