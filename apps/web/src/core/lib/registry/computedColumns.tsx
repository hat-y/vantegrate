import type { ReactNode } from 'react';
import type { OrderCurrencyTotalDto } from '@vantegrate/api-types';
import type { RecordEnvelope } from '@/core/types/customObjects';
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

/** What a list calls a column whose field label says something else for this object. */
export function columnLabel(objectKey: string, apiName: string): string | undefined {
  return isSqlOrderApiName(objectKey) && apiName === 'Name' ? 'Número' : undefined;
}
