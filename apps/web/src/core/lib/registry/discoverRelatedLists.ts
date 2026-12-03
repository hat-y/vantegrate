import type { FieldDefinition } from '@/custom/types/customObjects';
import { isRelationshipField, resolveLookupTarget } from './lookupTarget';
import { pluralLabelEs, singularLabelEs } from './entityLabels';
import { slugify } from '@/core/components/navigation/mergeNav';

/** Minimal object shape needed for discovery (subset of ObjectDefinition). */
export interface RelatedListObjectInfo {
  apiName: string;
  label?: string;
  pluralLabel?: string;
  isActive?: boolean;
}

export interface RelatedListDefinition {
  /** Stable key for React lists: `${childApiName}:${foreignKeyFieldApiName}`. */
  key: string;
  childObjectApiName: string;
  /** Plural label shown as the related-list title. */
  label: string;
  /** Singular schema label for CTAs («Nuevo pedido»), never the raw apiName. */
  singularLabel: string;
  /** URL slug for `/sellium/${slug}/…` links. */
  slug: string;
  /** Lookup field apiName on the child that points at the parent. */
  foreignKeyFieldApiName: string;
  foreignKeyFieldLabel: string;
  /** Hide create + row edit/delete (SQL-backed children such as Order). */
  readOnly?: boolean;
  /**
   * Pedido ↔ Producto line items (`order_items`). Not reverse-lookup discovery;
   * injected when the parent is Order.
   */
  kind?: 'order-items';
}

/**
 * Built-in Sellium entity routes use fixed English plural slugs. Dynamic
 * objects keep slugify(pluralLabel). This map is platform routing, not
 * per-client branching.
 */
const BUILT_IN_ENTITY_SLUGS: Record<string, string> = {
  category: 'categories',
  customer: 'customers',
  order: 'orders',
  product: 'products',
};

/**
 * Normalize apiNames for comparison: strip trailing `__c`, lowercase.
 * Custom objects may be stored with or without the suffix depending on
 * whether the lookup config was authored against the bare or stored form.
 */
export function normalizeObjectApiName(apiName: string): string {
  return apiName.trim().replace(/__c$/i, '').toLowerCase();
}

/** Resolve the URL slug used by EntityScreen links for an object. */
export function resolveEntitySlug(obj: RelatedListObjectInfo): string {
  const builtIn = BUILT_IN_ENTITY_SLUGS[normalizeObjectApiName(obj.apiName)];
  if (builtIn) return builtIn;
  const slugBase = (obj.pluralLabel || obj.label || obj.apiName).trim();
  return slugify(slugBase) || slugify(obj.apiName);
}

/**
 * Discover related lists for `parentApiName` by scanning every other object's
 * relationship fields (kind=lookup or stale *Id FKs). Inactive objects are
 * skipped. Multiple lookups from the same child to the parent yield multiple
 * related lists (same as Salesforce).
 */
export function discoverRelatedLists(
  parentApiName: string,
  objects: ReadonlyArray<RelatedListObjectInfo>,
  fieldsByObject: ReadonlyMap<string, ReadonlyArray<FieldDefinition>>,
): RelatedListDefinition[] {
  const parentKey = normalizeObjectApiName(parentApiName);
  if (!parentKey) return [];

  const out: RelatedListDefinition[] = [];

  for (const obj of objects) {
    if (obj.isActive === false) continue;
    if (normalizeObjectApiName(obj.apiName) === parentKey) continue;

    const fields = fieldsByObject.get(obj.apiName) ?? [];
    for (const field of fields) {
      if (!isRelationshipField(field)) continue;
      const target = resolveLookupTarget(field);
      if (!target || normalizeObjectApiName(target) !== parentKey) continue;

      const label = pluralLabelEs(obj.apiName, {
        label: obj.label,
        pluralLabel: obj.pluralLabel,
      });
      const singularRaw = singularLabelEs(obj.apiName, {
        label: obj.label,
        pluralLabel: obj.pluralLabel,
      });
      const singularLabel =
        singularRaw.charAt(0).toUpperCase() + singularRaw.slice(1);

      out.push({
        key: `${obj.apiName}:${field.apiName}`,
        childObjectApiName: obj.apiName,
        label,
        singularLabel,
        slug: resolveEntitySlug(obj),
        foreignKeyFieldApiName: field.apiName,
        foreignKeyFieldLabel: field.label,
      });
    }
  }

  // Stable order: label, then foreign key (deterministic for SSR).
  out.sort((a, b) => {
    const byLabel = a.label.localeCompare(b.label, 'es');
    if (byLabel !== 0) return byLabel;
    return a.foreignKeyFieldApiName.localeCompare(b.foreignKeyFieldApiName);
  });

  return out;
}
