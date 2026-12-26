/**
 * Synthetic FieldDefinition catalog for Arconte Mesa de entrada filters.
 * Reuses the shared `FilterPanel` primitive (`@/core/components/entity/FilterPanel`),
 * following the exact same pattern as Chat Console (`conversationFilterCatalog.ts`).
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import type { FilterCriterion } from '@/core/lib/filterOperators';
import {
  DOCUMENT_TYPE_LABEL,
  INBOX_PERIODS,
  SOURCE_LONG_LABEL,
  type DocumentSource,
} from './contract';

const SYNTH_OBJECT_ID = 'arconte-document';
const NOW = '1970-01-01T00:00:00.000Z';

function field(
  partial: Pick<FieldDefinition, 'apiName' | 'label' | 'kind' | 'displayOrder'> & {
    config?: unknown;
  },
): FieldDefinition {
  return {
    id: `arconte-field-${partial.apiName}`,
    objectId: SYNTH_OBJECT_ID,
    apiName: partial.apiName,
    label: partial.label,
    kind: partial.kind,
    required: false,
    isUnique: false,
    defaultValue: null,
    config: partial.config ?? null,
    isIndexed: true,
    isActive: true,
    displayOrder: partial.displayOrder,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export interface ArconteServerFilters {
  days: number | null;
  source: DocumentSource | null;
  documentType: string | null;
  supplier: string;
  minTotal: string;
  maxTotal: string;
  dateFrom: string;
  dateTo: string;
}

export function buildArconteFilterFields(
  sourceCounts?: Record<string, number>,
): FieldDefinition[] {
  const sourceLabel = (src: DocumentSource) => {
    const n = sourceCounts?.[src];
    return typeof n === 'number' ? `${SOURCE_LONG_LABEL[src]} (${n})` : SOURCE_LONG_LABEL[src];
  };

  return [
    field({
      apiName: 'days',
      label: 'Recibidos',
      kind: 'picklist',
      displayOrder: 10,
      config: {
        options: INBOX_PERIODS.map((p) => ({ value: String(p.days), label: p.label })),
      },
    }),
    field({
      apiName: 'source',
      label: 'Origen',
      kind: 'picklist',
      displayOrder: 20,
      config: {
        options: (['upload', 'whatsapp', 'email'] as const).map((src) => ({
          value: src,
          label: sourceLabel(src),
        })),
      },
    }),
    field({
      apiName: 'documentType',
      label: 'Tipo de comprobante',
      kind: 'picklist',
      displayOrder: 30,
      config: {
        options: Object.entries(DOCUMENT_TYPE_LABEL).map(([value, label]) => ({ value, label })),
      },
    }),
    field({
      apiName: 'supplier',
      label: 'Proveedor',
      kind: 'text',
      displayOrder: 40,
    }),
    field({
      apiName: 'totalAmount',
      label: 'Total',
      kind: 'number',
      displayOrder: 50,
    }),
    field({
      apiName: 'issueDate',
      label: 'Fecha',
      kind: 'date',
      displayOrder: 60,
    }),
  ];
}

/** Converts active URL filters into FilterPanel criteria rows. */
export function filtersToCriteria(f: ArconteServerFilters): FilterCriterion[] {
  const out: FilterCriterion[] = [];
  let idx = 0;
  const push = (fieldName: string, operator: FilterCriterion['operator'], value: string) => {
    out.push({ id: `arconte-c-${++idx}`, field: fieldName, operator, value });
  };
  if (f.days !== null) push('days', '__eq', String(f.days));
  if (f.source) push('source', '__eq', f.source);
  if (f.documentType) push('documentType', '__eq', f.documentType);
  if (f.supplier) push('supplier', '__like', f.supplier);
  if (f.minTotal && f.maxTotal && f.minTotal === f.maxTotal) {
    push('totalAmount', '__eq', f.minTotal);
  } else {
    if (f.minTotal) push('totalAmount', '__gte', f.minTotal);
    if (f.maxTotal) push('totalAmount', '__lte', f.maxTotal);
  }
  if (f.dateFrom && f.dateTo && f.dateFrom === f.dateTo) {
    push('issueDate', '__eq', f.dateFrom);
  } else {
    if (f.dateFrom) push('issueDate', '__gte', f.dateFrom);
    if (f.dateTo) push('issueDate', '__lte', f.dateTo);
  }
  return out;
}

const VALID_SOURCES = new Set<string>(['upload', 'whatsapp', 'email']);
const VALID_DAYS = new Set<number>(INBOX_PERIODS.map((p) => p.days));

/** Projects FilterPanel criteria back into URL/API filter values. */
export function criteriaToFilters(criteria: readonly FilterCriterion[]): ArconteServerFilters {
  const out: ArconteServerFilters = {
    days: null,
    source: null,
    documentType: null,
    supplier: '',
    minTotal: '',
    maxTotal: '',
    dateFrom: '',
    dateTo: '',
  };

  for (const c of criteria) {
    const val = c.value.trim();
    if (!val) continue;
    switch (c.field) {
      case 'days': {
        const n = Number(val);
        if (VALID_DAYS.has(n)) out.days = n;
        break;
      }
      case 'source': {
        if (VALID_SOURCES.has(val)) out.source = val as DocumentSource;
        break;
      }
      case 'documentType': {
        if (val in DOCUMENT_TYPE_LABEL) out.documentType = val;
        break;
      }
      case 'supplier': {
        out.supplier = val;
        break;
      }
      case 'totalAmount': {
        if (c.operator === '__eq') {
          out.minTotal = val;
          out.maxTotal = val;
        } else if (c.operator === '__gte' || c.operator === '__gt') {
          out.minTotal = val;
        } else if (c.operator === '__lte' || c.operator === '__lt') {
          out.maxTotal = val;
        }
        break;
      }
      case 'issueDate': {
        if (c.operator === '__eq') {
          out.dateFrom = val;
          out.dateTo = val;
        } else if (c.operator === '__gte' || c.operator === '__gt') {
          out.dateFrom = val;
        } else if (c.operator === '__lte' || c.operator === '__lt') {
          out.dateTo = val;
        }
        break;
      }
    }
  }

  return out;
}
