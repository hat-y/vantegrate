import type { FieldKind } from '@/custom/types/customObjects';
import type { RecordEnvelope } from '@/custom/types/customObjects';
import type { RelatedListColumn } from './relatedLists.types';
import { recordDisplayLabel } from './recordDisplayLabel';

/** Record-shaped bags from list pages may omit `data`. */
type RecordDataCarrier = { data?: Record<string, unknown> | null };

function readObjectKey(
  data: Record<string, unknown> | null | undefined,
  apiName: string,
): unknown {
  if (!data || typeof data !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(data, apiName)) {
    return data[apiName];
  }
  const lower = apiName.toLowerCase();
  for (const [key, value] of Object.entries(data)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

/**
 * Read a field from a related-list row. Keys are matched case-insensitively
 * so schema `Name` still resolves when the payload stored `name`.
 */
export function readRecordField(
  record: RecordDataCarrier,
  apiName: string,
): unknown {
  return readObjectKey(
    record.data as Record<string, unknown> | null | undefined,
    apiName,
  );
}

function coerceNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pushUnique(out: unknown[], seen: Set<string>, value: unknown): void {
  if (value == null || value === '') return;
  const key = String(value);
  if (seen.has(key)) return;
  seen.add(key);
  out.push(value);
}

/**
 * Collect values for a schema field from the row and from `items[]` lines
 * (Pedido M2M via order_items). A single `productId` column can then show
 * every product on the order.
 */
export function collectRecordFieldValues(
  record: RecordDataCarrier,
  apiName: string,
): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  const isItemsField = apiName.toLowerCase() === 'items';

  const direct = readRecordField(record, apiName);
  if (Array.isArray(direct) && !isItemsField) {
    for (const value of direct) pushUnique(out, seen, value);
  } else {
    pushUnique(out, seen, direct);
  }

  if (isItemsField) return out;

  const lines = readRecordField(record, 'items');
  if (!Array.isArray(lines)) return out;
  for (const entry of lines) {
    if (!entry || typeof entry !== 'object') continue;
    pushUnique(
      out,
      seen,
      readObjectKey(entry as Record<string, unknown>, apiName),
    );
  }
  return out;
}

export function recordFieldHasValue(
  record: RecordDataCarrier,
  apiName: string,
): boolean {
  return collectRecordFieldValues(record, apiName).length > 0;
}

/** Lookup cells: one id, or every id from items[] lines. */
export function asLookupIds(value: unknown): string[] {
  if (value == null || value === '') return [];
  const list = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of list) {
    if (entry == null || entry === '') continue;
    const id = String(entry).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function numbersFromItems(
  record: RecordDataCarrier,
  apiName: string,
): number[] {
  const lines = readRecordField(record, 'items');
  if (!Array.isArray(lines)) return [];
  const out: number[] = [];
  for (const entry of lines) {
    if (!entry || typeof entry !== 'object') continue;
    const n = coerceNumber(
      readObjectKey(entry as Record<string, unknown>, apiName),
    );
    if (n != null) out.push(n);
  }
  return out;
}

/**
 * Compact cell value: lookups keep every id. Numbers prefer a top-level
 * value (Producto → Pedidos scoped qty) and otherwise sum items[] so two
 * lines of qty 2 count as 4.
 */
export function scalarCellValue(
  record: RecordDataCarrier,
  apiName: string,
  kind?: FieldKind,
): unknown {
  if (kind === 'number' || apiName.toLowerCase() === 'qty') {
    const direct = coerceNumber(readRecordField(record, apiName));
    if (direct != null) return direct;
    const fromLines = numbersFromItems(record, apiName);
    if (fromLines.length === 0) return undefined;
    return fromLines.reduce((sum, n) => sum + n, 0);
  }
  const values = collectRecordFieldValues(record, apiName);
  if (values.length === 0) return undefined;
  if (kind === 'lookup' || apiName.toLowerCase().endsWith('id')) {
    return values.length === 1 ? values[0] : values;
  }
  return values[0];
}

/** Sum qty per related id from items[] (or the scoped top-level pair). */
export function lineQtyByLookupId(
  record: RecordDataCarrier,
  lookupApiName = 'productId',
): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (id: unknown, qty: unknown) => {
    if (typeof id !== 'string' || !id.trim()) return;
    const n = coerceNumber(qty);
    if (n == null) return;
    const key = id.trim();
    out[key] = (out[key] ?? 0) + n;
  };

  const lines = readRecordField(record, 'items');
  const focusId = readRecordField(record, lookupApiName);
  if (Array.isArray(lines) && lines.length > 0) {
    for (const entry of lines) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      const id = readObjectKey(row, lookupApiName);
      if (
        typeof focusId === 'string' &&
        focusId &&
        String(id) !== focusId
      ) {
        continue;
      }
      add(id, readObjectKey(row, 'qty'));
    }
    if (Object.keys(out).length > 0) return out;
  }
  add(focusId, readRecordField(record, 'qty'));
  return out;
}

export function formatLookupQtyLabel(label: string, qty?: number): string {
  if (qty == null || qty <= 0) return label;
  return `${label} ×${qty}`;
}

function isStickyRelatedColumn(apiName: string): boolean {
  return apiName.toLowerCase() === 'name';
}

/**
 * Drop related-list columns that are empty on every row (e.g. Pedido.productId
 * after lines moved to items[]). Keep Name so the grid still has a primary
 * cell even when the payload used `name`/`nombre`. If everything would vanish,
 * leave the original columns.
 */
export function pruneEmptyRelatedColumns(
  columns: ReadonlyArray<RelatedListColumn>,
  items: ReadonlyArray<RecordDataCarrier>,
): RelatedListColumn[] {
  if (items.length === 0) return [...columns];
  const kept = columns.filter(
    (col) =>
      isStickyRelatedColumn(col.apiName) ||
      items.some((item) => recordFieldHasValue(item, col.apiName)),
  );
  return kept.length > 0 ? kept : [...columns];
}

/** Display value for a Name column: field, then any label-ish key, then id. */
export function relatedNameCell(
  record: RecordEnvelope,
  apiName: string,
): string {
  const raw = readRecordField(record, apiName);
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw != null && raw !== '') return String(raw);
  return recordDisplayLabel(record);
}
