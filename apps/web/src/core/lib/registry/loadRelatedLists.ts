// ---------------------------------------------------------------------------
// loadRelatedLists.ts — server-side loader for Salesforce-style related lists.
//
// Discovers reverse lookups for a parent record, then fetches a compact page
// of child rows per relationship. Lives in core so every app gets Relacionados
// without per-client wiring. Uses backServerFetch (no customObjectsClient).
// ---------------------------------------------------------------------------

import { cache } from 'react';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { createLimiter, REFERENCE_CONCURRENCY } from '@/core/lib/concurrency';
import type {
  FieldDefinition,
  ObjectDefinition,
  RecordEnvelope,
  RecordListEnvelope,
} from '@/core/types/customObjects';
import { RESERVED_RECORD_KEYS, collectObjectPages } from '@/core/types/customObjects';
import {
  discoverRelatedLists,
  type RelatedListDefinition,
} from './discoverRelatedLists';
import { displayFieldLabel } from './entityLabels';
import {
  isRelationshipField,
  promoteLookupLikeFields,
  resolveLookupTarget,
} from './lookupTarget';
import {
  RELATED_LIST_PAGE_SIZE,
  type RelatedListColumn,
  type RelatedListPayload,
} from './relatedLists.types';
import { collectRecordFieldValues, pruneEmptyRelatedColumns } from './relatedListValues';
import { lookupIssueText, recordName } from './lookupNames';
import { isSqlOrderApiName, listSqlOrders, getSqlOrderRaw } from './sqlOrders';

export {
  RELATED_LIST_PAGE_SIZE,
  type RelatedListColumn,
  type RelatedListPayload,
} from './relatedLists.types';

const MAX_RELATED_COLUMNS = 5;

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

function isNameField(field: FieldDefinition): boolean {
  return field.apiName === 'Name' || field.apiName === 'name';
}

/** Pick a compact column set: Name/status first, then displayOrder. */
export function pickRelatedListColumns(
  fields: ReadonlyArray<FieldDefinition>,
): RelatedListColumn[] {
  const reserved = new Set<string>(RESERVED_RECORD_KEYS);
  const active = fields
    .filter((f) => f.isActive !== false && !reserved.has(f.apiName))
    .slice()
    .sort((a, b) => a.displayOrder - b.displayOrder);

  const name = active.find(isNameField) ?? null;
  const status = active.find((f) => f.apiName === 'status' || f.apiName === 'Status') ?? null;
  const rest = active.filter((f) => f !== name && f !== status);
  const scalars = rest.filter(
    (f) => !isRelationshipField(f) && f.kind !== 'array',
  );
  const lookups = rest.filter((f) => isRelationshipField(f));
  const chosen = [name, status, ...scalars, ...lookups]
    .filter((f): f is FieldDefinition => f != null)
    .slice(0, MAX_RELATED_COLUMNS);

  return chosen.map((f) => {
    const config = f.config as
      | { options?: Array<string | { value: string; label: string }> }
      | undefined;
    const options = (config?.options ?? []).map((o) =>
      typeof o === 'string'
        ? { value: o, label: o.charAt(0).toUpperCase() + o.slice(1) }
        : {
            value: o.value,
            label:
              o.label?.trim() ||
              o.value.charAt(0).toUpperCase() + o.value.slice(1),
          },
    );
    return {
      apiName: f.apiName,
      label: displayFieldLabel(f),
      kind: f.kind,
      ...(options.length > 0 ? { options } : {}),
    };
  });
}

async function fetchSqlOrderRelatedRecords(
  def: RelatedListDefinition,
  parentRecordId: string,
): Promise<{ items: RecordEnvelope[]; total: number | null; loadError?: string }> {
  const fk = def.foreignKeyFieldApiName;
  const query: {
    page: number;
    pageSize: number;
    legacy: 'offset';
    customerId?: string;
    productId?: string;
  } = { page: 1, pageSize: RELATED_LIST_PAGE_SIZE, legacy: 'offset' };
  if (fk === 'customerId') query.customerId = parentRecordId;
  else if (fk === 'productId') query.productId = parentRecordId;
  else return { items: [], total: 0 };

  try {
    const listed = await listSqlOrders(query);
    // `listed` is a RecordListEnvelope (cursor | offset). The caller asks
    // for `total`, which is only present in the legacy branch; we force
    // legacy above so the union narrows to the offset envelope here.
    const total =
      'total' in listed && typeof listed.total === 'number' ? listed.total : 0;
    return { items: listed.items, total };
  } catch {
    return {
      items: [],
      total: null,
      loadError:
        'No se pudieron cargar estos registros. Probá de nuevo más tarde.',
    };
  }
}

async function fetchRelatedRecords(
  def: RelatedListDefinition,
  parentRecordId: string,
): Promise<{ items: RecordEnvelope[]; total: number | null; loadError?: string }> {
  if (isSqlOrderApiName(def.childObjectApiName)) {
    return fetchSqlOrderRelatedRecords(def, parentRecordId);
  }

  const qs = new URLSearchParams();
  qs.set('legacy', 'offset');
  qs.set('page', '1');
  qs.set('pageSize', String(RELATED_LIST_PAGE_SIZE));
  qs.set('sort', '-createdAt');
  qs.set(`filter[${def.foreignKeyFieldApiName}]`, parentRecordId);

  try {
    const result = await backServerFetch<RecordListEnvelope>(
      `/objects/${encodeURIComponent(def.childObjectApiName)}/records?${qs}`,
    );
    const items = Array.isArray(result?.items) ? result.items : [];
    const total =
      result && typeof (result as { total?: unknown }).total === 'number'
        ? (result as { total: number }).total
        : null;
    return { items, total };
  } catch {
    // Sort-key rejection: retry without sort so a single bad child object
    // never blanks the whole Relacionados tab.
    try {
      qs.delete('sort');
      const result = await backServerFetch<RecordListEnvelope>(
        `/objects/${encodeURIComponent(def.childObjectApiName)}/records?${qs}`,
      );
      const items = Array.isArray(result?.items) ? result.items : [];
      const total =
        result && typeof (result as { total?: unknown }).total === 'number'
          ? (result as { total: number }).total
          : null;
      return { items, total };
    } catch {
      return {
        items: [],
        total: null,
        loadError: 'No se pudieron cargar estos registros. Probá de nuevo más tarde.',
      };
    }
  }
}

type ReferenceName = { name: string; issue?: boolean };
type ReferenceReader = (target: string, id: string) => Promise<ReferenceName>;
type RelatedLookupOptions = Record<string, Array<{ value: string; label: string; stock?: number }>>;

/**
 * Names of the records outside the option pages: each one is read once per load, however many lists
 * point at it, and only a few at a time.
 */
function createReferenceReader(): ReferenceReader {
  const limit = createLimiter(REFERENCE_CONCURRENCY);
  const reads = new Map<string, Promise<ReferenceName>>();
  return (target, id) => {
    const key = `${target}:${id}`;
    let read = reads.get(key);
    if (!read) {
      read = limit(async () => {
        try {
          const record = await backServerFetch<RecordEnvelope>(
            `/objects/${encodeURIComponent(target)}/records/${encodeURIComponent(id)}`,
          );
          return { name: recordName(record) };
        } catch (err) {
          return { name: lookupIssueText(err), issue: true };
        }
      });
      reads.set(key, read);
    }
    return read;
  };
}

async function resolveRelatedLookupLabels(
  columns: RelatedListColumn[],
  fields: FieldDefinition[],
  items: RecordEnvelope[],
  options: RelatedLookupOptions,
  readName: ReferenceReader,
): Promise<{
  lookupLabels: Record<string, Record<string, string>>;
  lookupIssues: Record<string, Record<string, string>>;
}> {
  const fieldByApi = new Map(fields.map((f) => [f.apiName, f]));
  const lookupLabels: Record<string, Record<string, string>> = {};
  const lookupIssues: Record<string, Record<string, string>> = {};

  await Promise.all(
    columns.map(async (col) => {
      const field = fieldByApi.get(col.apiName);
      if (!field) return;
      if (col.kind !== 'lookup' && field.kind !== 'lookup') return;
      const target = resolveLookupTarget(field);
      if (!target) return;
      // The option page of the target already names most of them.
      const known = new Map((options[col.apiName] ?? []).map((o) => [o.value, o.label] as const));
      const labels: Record<string, string> = {};
      const issues: Record<string, string> = {};
      const ids = new Set(
        items
          .flatMap((item) => collectRecordFieldValues(item, col.apiName))
          .filter((raw) => raw != null && raw !== '')
          .map(String),
      );
      await Promise.all(
        Array.from(ids).map(async (id) => {
          const seen = known.get(id);
          const found = seen !== undefined ? { name: seen } : await readName(target, id);
          if (found.issue) issues[id] = found.name;
          else labels[id] = found.name;
        }),
      );
      lookupLabels[col.apiName] = labels;
      lookupIssues[col.apiName] = issues;
    }),
  );
  return { lookupLabels, lookupIssues };
}

async function loadOrderProductLines(
  parentRecordId: string,
  productFields: FieldDefinition[],
  readName: ReferenceReader,
): Promise<RelatedListPayload> {
  const definition = {
    key: 'Order:items',
    childObjectApiName: 'Product',
    label: 'Productos',
    singularLabel: 'Producto',
    slug: 'products',
    foreignKeyFieldApiName: 'orderId',
    foreignKeyFieldLabel: 'Pedido',
    kind: 'order-items' as const,
  };
  const columns: RelatedListColumn[] = [
    { apiName: 'Name', label: 'Producto', kind: 'text' },
    { apiName: 'qty', label: 'Cantidad', kind: 'number' },
    { apiName: 'unitPriceCents', label: 'Precio', kind: 'number' },
  ];

  try {
    const [order, lookupOptions] = await Promise.all([
      getSqlOrderRaw(parentRecordId),
      hydrateRelatedLookupOptions(productFields, [
        { fieldApiName: 'productId', targetApiName: 'Product' },
      ]),
    ]);
    const products = new Map((lookupOptions.productId ?? []).map((o) => [o.value, o.label] as const));
    const lines = order.items ?? [];
    const items: RecordEnvelope[] = await Promise.all(
      lines.map(async (line) => {
        const seen = products.get(line.productId);
        // The line stays, saying why it has no name.
        const { name, issue: unresolved } =
          seen !== undefined ? { name: seen, issue: false } : await readName('Product', line.productId);
        return {
          id: line.id ?? `${line.productId}:${line.qty}`,
          objectId: 'sql:order_items',
          data: {
            Name: name,
            ...(unresolved ? { unresolved } : {}),
            productId: line.productId,
            qty: line.qty,
            unitPriceCents: line.unitPriceCents ?? null,
            orderId: parentRecordId,
          },
          createdAt: toIsoFallback(order.createdAt),
          updatedAt: toIsoFallback(order.updatedAt),
          deletedAt: null,
          createdBy: order.ownerId ?? '',
          lastModifiedBy: order.ownerId ?? '',
        };
      }),
    );
    return {
      definition,
      columns,
      fields: productFields.filter((f) => f.isActive !== false),
      items,
      total: items.length,
      lookupOptions,
    };
  } catch {
    return {
      definition,
      columns,
      fields: productFields.filter((f) => f.isActive !== false),
      items: [],
      total: null,
      loadError:
        'No se pudieron cargar los productos del pedido. Probá de nuevo más tarde.',
    };
  }
}

function toIsoFallback(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

const listLookupTargetOptions = cache(async (
  targetApiName: string,
): Promise<Array<{ value: string; label: string; stock?: number }>> => {
  const qs = new URLSearchParams();
  qs.set('legacy', 'offset');
  qs.set('page', '1');
  qs.set('pageSize', '100');
  qs.set('sort', '-createdAt');
  try {
    const result = await backServerFetch<RecordListEnvelope>(
      `/objects/${encodeURIComponent(targetApiName)}/records?${qs}`,
    );
    const items = Array.isArray(result?.items) ? result.items : [];
    return items.map((record) => {
      // The Product CO data payload mirrors the SQL `product_stock.stock`
      // value (see backend tests/setup). Other COs (Customer, Category, …)
      // don't carry a stock snapshot — leave `stock` undefined so consumers
      // skip the qty check.
      const data = (record.data ?? {}) as Record<string, unknown>;
      const rawStock = data.stock;
      const stock = typeof rawStock === 'number' && Number.isFinite(rawStock) ? rawStock : undefined;
      return {
        value: record.id,
        label: recordName(record),
        ...(stock !== undefined ? { stock } : {}),
      };
    });
  } catch {
    return [];
  }
});

async function hydrateRelatedLookupOptions(
  fields: ReadonlyArray<FieldDefinition>,
  extraTargets: ReadonlyArray<{ fieldApiName: string; targetApiName: string }> = [],
): Promise<Record<string, Array<{ value: string; label: string; stock?: number }>>> {
  const targets = new Map<string, string>();
  for (const field of fields) {
    if (field.isActive === false || field.kind !== 'lookup') continue;
    const target = resolveLookupTarget(field);
    if (target) targets.set(field.apiName, target);
  }
  for (const extra of extraTargets) {
    if (!targets.has(extra.fieldApiName)) {
      targets.set(extra.fieldApiName, extra.targetApiName);
    }
  }
  if (targets.size === 0) return {};

  const unique = Array.from(new Set(targets.values()));
  const fetched = await Promise.all(
    unique.map(async (target) => {
      const options = await listLookupTargetOptions(target);
      return [target, options] as const;
    }),
  );
  const byTarget = new Map(fetched);
  const out: Record<string, Array<{ value: string; label: string; stock?: number }>> = {};
  for (const [fieldApiName, target] of targets) {
    out[fieldApiName] = byTarget.get(target) ?? [];
  }
  return out;
}

function hasNameColumn(columns: ReadonlyArray<RelatedListColumn>): boolean {
  return columns.some((c) => c.apiName === 'Name' || c.apiName === 'name');
}

function withNameColumn(
  columns: RelatedListColumn[],
  label: string,
): RelatedListColumn[] {
  if (hasNameColumn(columns)) return columns;
  return [
    { apiName: 'Name', label, kind: 'text' as const },
    ...columns,
  ].slice(0, MAX_RELATED_COLUMNS);
}

function finalizeRelatedList(payload: RelatedListPayload): RelatedListPayload {
  return {
    ...payload,
    columns: pruneEmptyRelatedColumns(payload.columns, payload.items),
  };
}

export async function loadRelatedListsForRecord(
  parentApiName: string,
  parentRecordId: string,
): Promise<RelatedListPayload[]> {
  const objects = await listObjectsCached();
  if (objects.length === 0) return [];

  const candidates = objects.filter(
    (o) => o.isActive !== false && o.apiName !== parentApiName,
  );

  const fieldEntries = await Promise.all(
    candidates.map(async (obj) => {
      const fields = await listFieldsCached(obj.apiName);
      return [obj.apiName, fields] as const;
    }),
  );
  const fieldsByObject = new Map<string, FieldDefinition[]>(fieldEntries);
  const readName = createReferenceReader();

  // Pedido → Productos is M2M via order_items (not a Product.orderId lookup).
  if (isSqlOrderApiName(parentApiName)) {
    const productFields =
      fieldsByObject.get('Product') ??
      fieldsByObject.get('Product__c') ??
      [];
    const linesList = loadOrderProductLines(parentRecordId, productFields, readName);
    // Still discover other inbound lists if any appear later.
    const definitions = discoverRelatedLists(
      parentApiName,
      objects,
      fieldsByObject,
    );
    const othersList = Promise.all(
      definitions.map(async (definition) => {
        const fields = fieldsByObject.get(definition.childObjectApiName) ?? [];
        const columns = withNameColumn(
          pickRelatedListColumns(
            fields.filter((f) => f.apiName !== definition.foreignKeyFieldApiName),
          ),
          definition.singularLabel,
        );
        const [{ items, total, loadError }, lookupOptions] = await Promise.all([
          fetchRelatedRecords(definition, parentRecordId),
          hydrateRelatedLookupOptions(fields),
        ]);
        const references = loadError
          ? {}
          : await resolveRelatedLookupLabels(columns, fields, items, lookupOptions, readName);
        return {
          definition,
          columns,
          fields: fields.filter((f) => f.isActive !== false),
          items,
          total,
          ...references,
          lookupOptions,
          ...(loadError ? { loadError } : {}),
        };
      }),
    );
    return [await linesList, ...(await othersList)].map(finalizeRelatedList);
  }

  const definitions = discoverRelatedLists(parentApiName, objects, fieldsByObject).map(
    (def) =>
      isSqlOrderApiName(def.childObjectApiName)
        ? { ...def, readOnly: true } // row edit/delete still CO; create uses SQL
        : def,
  );
  if (definitions.length === 0) return [];

  const lists = await Promise.all(
    definitions.map(async (definition) => {
      const fields = fieldsByObject.get(definition.childObjectApiName) ?? [];
      // Drop the FK column from the grid (always equals the parent).
      let columns = withNameColumn(
        pickRelatedListColumns(
          fields.filter((f) => f.apiName !== definition.foreignKeyFieldApiName),
        ),
        isSqlOrderApiName(definition.childObjectApiName)
          ? 'Pedido'
          : definition.singularLabel,
      );
      // Product → Pedidos: hide the flattened productId; show qty for that product.
      if (
        isSqlOrderApiName(definition.childObjectApiName) &&
        definition.foreignKeyFieldApiName === 'productId'
      ) {
        columns = columns.filter((c) => c.apiName !== 'productId');
        if (!columns.some((c) => c.apiName === 'qty')) {
          columns = [
            ...columns.slice(0, 2),
            { apiName: 'qty', label: 'Cantidad', kind: 'number' as const },
            ...columns.slice(2),
          ].slice(0, MAX_RELATED_COLUMNS);
        }
      }
      const [{ items, total, loadError }, lookupOptions] = await Promise.all([
        fetchRelatedRecords(definition, parentRecordId),
        hydrateRelatedLookupOptions(
          fields,
          isSqlOrderApiName(definition.childObjectApiName)
            ? [{ fieldApiName: 'productId', targetApiName: 'Product' }]
            : [],
        ),
      ]);
      const references = loadError
        ? {}
        : await resolveRelatedLookupLabels(columns, fields, items, lookupOptions, readName);
      return {
        definition,
        columns,
        fields: fields.filter((f) => f.isActive !== false),
        items,
        total,
        ...references,
        lookupOptions,
        ...(loadError ? { loadError } : {}),
      };
    }),
  );
  return lists.map(finalizeRelatedList);
}
