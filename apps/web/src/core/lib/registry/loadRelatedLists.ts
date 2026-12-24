// ---------------------------------------------------------------------------
// loadRelatedLists.ts — server-side loader of «Relacionados».
//
// Discovers what points at a record and reads the first page of each list, with
// the columns, the order and the permissions of the child's own list.
// ---------------------------------------------------------------------------

import { cache } from 'react';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { capabilitiesFromGrants, seesEveryRecord } from '@/core/lib/permissions/capabilitiesFromGrants';
import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';
import type { FieldDefinition, ObjectDefinition } from '@/core/types/customObjects';
import { RESERVED_RECORD_KEYS, collectObjectPages } from '@/core/types/customObjects';
import {
  discoverRelatedLists,
  normalizeObjectApiName,
  type RelatedListDefinition,
} from './discoverRelatedLists';
import { displayFieldLabel, pluralLabelEs, singularLabelEs } from './entityLabels';
import { defaultListFields } from './defaultListColumns';
import { promoteLookupLikeFields } from './lookupTarget';
import { loadOrderProductOptions } from './orderProductOptions';
import { isNeverShown } from './recordLockedFields';
import type { RelatedListColumn, RelatedListPayload } from './relatedLists.types';
import { isDenied, readRelatedPage, relatedLookupOptions } from './relatedPage';
import { objectHasRecordPage } from './recordPages';
import { resolveCustomNavigation } from '@/core/navigation/serverNavigation';
import { getTabSlug } from '@/core/navigation/types';
import { isSqlOrderApiName } from './sqlOrderHelpers';

export {
  RELATED_LIST_PAGE_SIZE,
  type RelatedListColumn,
  type RelatedListPayload,
} from './relatedLists.types';

function unwrapItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { items?: unknown[] };
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

function unwrapSchemaFields(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { fields?: { items?: unknown[] }; items?: unknown[] };
    if (obj.fields && Array.isArray(obj.fields.items)) return obj.fields.items;
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

const listObjectsCached = cache(async (): Promise<ObjectDefinition[]> => {
  try {
    // Rust caps pageSize at 100: follow the pages so no object is missing.
    const raw = await collectObjectPages((page) =>
      backServerFetch<unknown>(`/objects?pageSize=100&page=${page}`),
    );
    return unwrapItems(raw) as ObjectDefinition[];
  } catch {
    return [];
  }
});

const listFieldsCached = cache(async (apiName: string): Promise<FieldDefinition[]> => {
  try {
    const raw = await backServerFetch<unknown>(
      `/objects/${encodeURIComponent(apiName)}/schema`,
    );
    const fields = unwrapSchemaFields(raw) as FieldDefinition[];
    const objects = await listObjectsCached();
    return promoteLookupLikeFields(fields, objects);
  } catch {
    return [];
  }
});

/** The columns the child's own list shows when nobody configured it. */
export function pickRelatedListColumns(
  fields: ReadonlyArray<FieldDefinition>,
): RelatedListColumn[] {
  const reserved = new Set<string>(RESERVED_RECORD_KEYS);
  const shown = defaultListFields(
    fields.filter((f) => f.isActive !== false && !reserved.has(f.apiName) && !isNeverShown(f)),
  );
  return shown.map((f) => ({
    apiName: f.apiName,
    label: displayFieldLabel(f),
    kind: f.kind,
    ...(f.section ? { section: f.section } : {}),
  }));
}

/** No field of an order points at a product: its lines do. */
function ordersByLines(order: ObjectDefinition): RelatedListDefinition {
  const names = { label: order.label, pluralLabel: order.pluralLabel };
  const singular = singularLabelEs(order.apiName, names);
  return {
    key: `${order.apiName}:productId`,
    childObjectApiName: order.apiName,
    label: pluralLabelEs(order.apiName, names),
    singularLabel: singular.charAt(0).toUpperCase() + singular.slice(1),
    slug: 'orders',
    foreignKeyFieldApiName: 'productId',
    foreignKeyFieldLabel: 'Producto',
    kind: 'by-lines',
  };
}

/**
 * The list of an object: its own screen for the ones with record pages; any other object is listed
 * only by a tab of the person's navigation, when an administrator gave it one.
 */
async function listHrefOf(definition: RelatedListDefinition): Promise<string | null> {
  if (objectHasRecordPage(normalizeObjectApiName(definition.childObjectApiName))) {
    return `/sellium/${definition.slug}`;
  }
  const apps = await navigationCached().catch(() => []);
  const child = normalizeObjectApiName(definition.childObjectApiName);
  for (const app of apps) {
    const tab = app.tabs.find((t) => t.OBJECT_API_NAME && normalizeObjectApiName(t.OBJECT_API_NAME) === child);
    if (tab) return `/${app.NAME}/${tab.SLUG ?? getTabSlug(tab.COMPONENT_KEY)}`;
  }
  return null;
}

const navigationCached = cache(() => resolveCustomNavigation('user'));

/** `null` when the person may not see the list: not even how many there are. */
async function loadList(
  definition: RelatedListDefinition,
  allFields: FieldDefinition[],
  parentRecordId: string,
  grants: readonly string[] | undefined,
): Promise<RelatedListPayload | null> {
  const child = definition.childObjectApiName;
  const foreignKey = definition.foreignKeyFieldApiName;
  if (grants && !capabilitiesFromGrants(child, grants).has('read')) return null;
  const readable = (apiName: string) =>
    !grants || fieldCapabilitiesFromGrants(child, apiName, grants).canRead;
  // Holding the list to a field the person cannot read would tell what it holds.
  if (definition.kind !== 'by-lines' && !readable(foreignKey)) return null;

  const fields = allFields.filter((f) => f.isActive !== false && readable(f.apiName));
  let columns = pickRelatedListColumns(fields.filter((f) => f.apiName !== foreignKey));
  if (!columns.some((c) => c.apiName === 'Name' || c.apiName === 'name')) {
    const label = isSqlOrderApiName(child) ? 'Número' : definition.singularLabel;
    columns = [{ apiName: 'Name', label, kind: 'text' }, ...columns];
  }

  const seesAll = Boolean(grants) && seesEveryRecord(child, grants as readonly string[]);
  const base = { definition, columns, fields, seesAll, listHref: await listHrefOf(definition) };
  try {
    const page = await readRelatedPage({
      childApiName: child,
      foreignKey,
      parentId: parentRecordId,
      query: { page: 1 },
    });
    const [lookupOptions, products] = await Promise.all([
      relatedLookupOptions(fields, page.items, foreignKey),
      // A new order asks for its products, with their price and stock.
      isSqlOrderApiName(child) ? loadOrderProductOptions() : null,
    ]);
    return {
      ...base,
      items: page.items,
      total: page.total,
      lookupOptions: products ? { ...lookupOptions, productId: products } : lookupOptions,
    };
  } catch (err) {
    if (typeof (err as { digest?: unknown })?.digest === 'string') throw err;
    if (isDenied(err)) return null;
    return {
      ...base,
      items: [],
      total: null,
      loadError: 'No se pudieron cargar estos registros. Probá de nuevo más tarde.',
    };
  }
}

/** `grants`: the person's, when the caller has them; the server refuses what they do not cover. */
export async function loadRelatedListsForRecord(
  parentApiName: string,
  parentRecordId: string,
  grants?: readonly string[],
): Promise<RelatedListPayload[]> {
  const objects = await listObjectsCached();
  if (objects.length === 0) return [];

  const candidates = objects.filter(
    (o) => o.isActive !== false && o.apiName !== parentApiName,
  );
  const fieldsByObject = new Map<string, FieldDefinition[]>(
    await Promise.all(
      candidates.map(async (obj) => [obj.apiName, await listFieldsCached(obj.apiName)] as const),
    ),
  );

  let definitions = discoverRelatedLists(parentApiName, objects, fieldsByObject).map((def) =>
    // An order is edited from its own page.
    isSqlOrderApiName(def.childObjectApiName) ? { ...def, readOnly: true } : def,
  );
  const order = candidates.find((o) => isSqlOrderApiName(o.apiName));
  if (order && normalizeObjectApiName(parentApiName) === 'product') {
    definitions = [
      ...definitions.filter((d) => d.childObjectApiName !== order.apiName),
      ordersByLines(order),
    ].sort((a, b) => a.label.localeCompare(b.label, 'es'));
  }

  const lists = await Promise.all(
    definitions.map((definition) =>
      loadList(
        definition,
        fieldsByObject.get(definition.childObjectApiName) ?? [],
        parentRecordId,
        grants,
      ),
    ),
  );
  return lists.filter((list): list is RelatedListPayload => list !== null);
}
