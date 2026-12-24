import type { ReactNode } from 'react';
import type { OrderCurrencyTotalDto } from '@vantegrate/api-types';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { formatCents } from '@/core/lib/money';
import { isSqlOrderApiName } from './sqlOrderHelpers';

/** A column of a list that is not a field: what the list answers about each row. */
export interface ComputedColumn {
  id: string;
  label: string;
  /** The sort key the server orders it by. */
  sort?: string;
  align?: 'right';
  width: number;
  render: (record: RecordEnvelope) => ReactNode;
}

const DAY = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** With its currency; an old order that mixes them has no single total. */
function total(record: RecordEnvelope): string {
  const totals = record.data?.totals as OrderCurrencyTotalDto[] | undefined;
  return totals?.length === 1 ? formatCents(totals[0].totalCents, totals[0].currency) : '—';
}

const ORDER_COLUMNS: readonly ComputedColumn[] = [
  {
    id: 'createdAt',
    sort: 'createdAt',
    label: 'Fecha',
    width: 120,
    render: (record) => {
      // The day in the tenant's zone, which the list is filtered by.
      const day = record.data?.createdDay;
      if (typeof day === 'string') return day.split('-').reverse().join('/');
      const date = new Date(record.createdAt);
      return Number.isNaN(date.getTime()) ? '—' : DAY.format(date);
    },
  },
  {
    id: 'lines',
    sort: 'lineCount',
    label: 'Productos',
    align: 'right',
    width: 144,
    render: (record) => (typeof record.data?.lineCount === 'number' ? record.data.lineCount : '—'),
  },
  { id: 'total', sort: 'total', label: 'Total', align: 'right', width: 148, render: total },
];

/** The computed columns of an object's list; they go before the status. */
export function computedColumns(objectKey: string): readonly ComputedColumn[] {
  return isSqlOrderApiName(objectKey) ? ORDER_COLUMNS : [];
}

/** In the orders of one product: how many units of it each order holds. */
export const PRODUCT_QUANTITY_COLUMN: ComputedColumn = {
  id: 'productQty',
  sort: 'productQty',
  label: 'Cantidad',
  align: 'right',
  width: 124,
  render: (record) => (typeof record.data?.productQty === 'number' ? record.data.productQty : '—'),
};

const TOTAL_HELP =
  'Compara el número de cada total, en pesos o en dólares. Los pedidos que mezclan monedas no tienen total.';

/**
 * What the filter panel offers beside the fields of an object: the columns its list counts. A
 * field of the tenant with one of these names takes its place, as in the server.
 */
export function computedFilterFields(
  objectKey: string,
  fields: ReadonlyArray<FieldDefinition>,
  byProduct: boolean,
): FieldDefinition[] {
  if (!isSqlOrderApiName(objectKey)) return [];
  const counted = (apiName: string, label: string, kind: 'date' | 'number', extra: object = {}, help?: string) =>
    ({
      id: `counted-${apiName}`,
      apiName,
      label,
      kind,
      help,
      config: { counted: true, ...extra },
      isActive: true,
      displayOrder: Number.MAX_SAFE_INTEGER,
    }) as unknown as FieldDefinition;
  return [
    counted('createdAt', 'Fecha', 'date'),
    counted('lineCount', 'Productos', 'number'),
    counted('total', 'Total', 'number', { moneyCents: true }, TOTAL_HELP),
    ...(byProduct ? [counted('productQty', 'Cantidad', 'number')] : []),
  ].filter((column) => !fields.some((f) => f.apiName === column.apiName));
}

/** What a list calls a column whose field label says something else for this object. */
export function columnLabel(objectKey: string, apiName: string): string | undefined {
  return isSqlOrderApiName(objectKey) && apiName === 'Name' ? 'Número' : undefined;
}

/** A field under the name its list gives it, for the panels that offer it. */
export function asListed(objectKey: string, field: FieldDefinition): FieldDefinition {
  const label = columnLabel(objectKey, field.apiName);
  return label ? { ...field, label } : field;
}
