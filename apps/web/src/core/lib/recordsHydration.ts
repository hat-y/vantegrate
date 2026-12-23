// ---------------------------------------------------------------------------
// recordsHydration.ts — pure helper that hydrates raw RecordEnvelope[] into
// typed columns + rows, driven by ObjectDefinition + FieldDefinition[].
//
// Used by the Sellium tabs (Clientes, Productos, Pedidos) to render dynamic
// columns from field metadata without hardcoding column lists.
// ---------------------------------------------------------------------------

import type {
  FieldDefinition,
  FieldKind,
  ObjectDefinition,
  RecordEnvelope,
} from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type RenderHint =
  | 'text'
  | 'number'
  | 'date'
  | 'boolean'
  | 'picklist'
  | 'badge'
  | 'currency'
  | 'image'
  | 'link';

export interface ColumnMeta {
  apiName: string; // base apiName
  label: string;
  kind: FieldKind;
  renderHint: RenderHint;
  config: unknown; // picklist options live here
  displayOrder: number;
}

export interface HydratedRow<T = Record<string, unknown>> {
  id: string; // lifted from envelope.id
  objectId: string; // lifted from envelope.objectId
  data: T; // base apiName keys (REQ-CONV-002)
  system: {
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
    createdBy: string;
    lastModifiedBy: string;
  };
}

// ---------------------------------------------------------------------------
// Render hint derivation
// ---------------------------------------------------------------------------

const CURRENCY_FIELD_NAMES = new Set(['priceCents', 'totalCents', 'unitPriceCents', 'costCents']);

const BADGE_FIELD_NAMES = new Set(['stock', 'status']);

const RENDER_HINT_BY_KIND: Record<FieldKind, RenderHint> = {
  text: 'text',
  number: 'number',
  date: 'date',
  boolean: 'boolean',
  picklist: 'picklist',
  lookup: 'text',
  array: 'text',
  image: 'image',
  link: 'link',
};

function resolveRenderHint(field: FieldDefinition): RenderHint {
  // Explicit render hint overrides based on apiName
  if (CURRENCY_FIELD_NAMES.has(field.apiName)) return 'currency';
  if (field.kind === 'number' && BADGE_FIELD_NAMES.has(field.apiName)) return 'badge';
  if (field.kind === 'text' && field.apiName === 'status') return 'badge';
  if (field.kind === 'picklist') return 'picklist';
  if (field.kind === 'boolean') return 'boolean';
  if (field.kind === 'image') return 'image';
  if (field.kind === 'link') return 'link';
  return RENDER_HINT_BY_KIND[field.kind] ?? 'text';
}

// ---------------------------------------------------------------------------
// hydrateRecords
// ---------------------------------------------------------------------------

export function hydrateRecords<T extends Record<string, unknown> = Record<string, unknown>>(
  _definition: ObjectDefinition,
  fields: FieldDefinition[],
  records: RecordEnvelope<T>[],
): { columns: ColumnMeta[]; rows: HydratedRow<T>[] } {
  // 1. Columns: active fields ordered by displayOrder ascending,
  //    ties broken by apiName lex.
  const activeFields = fields
    .filter((f) => f.isActive !== false)
    .slice()
    .sort((a, b) => {
      if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
      return a.apiName.localeCompare(b.apiName);
    });

  const columns: ColumnMeta[] = activeFields.map((f) => ({
    apiName: f.apiName.endsWith('__c') ? f.apiName.slice(0, -3) : f.apiName,
    label: f.label,
    kind: f.kind,
    renderHint: resolveRenderHint(f),
    config: f.config,
    displayOrder: f.displayOrder,
  }));

  // 2. Rows: lift system fields from the envelope, keep data verbatim.
  const rows: HydratedRow<T>[] = records.map((r) => ({
    id: r.id,
    objectId: r.objectId,
    data: r.data,
    system: {
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      deletedAt: r.deletedAt,
      createdBy: r.createdBy,
      lastModifiedBy: r.lastModifiedBy,
    },
  }));

  return { columns, rows };
}
