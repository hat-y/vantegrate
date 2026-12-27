import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatMoney, isoToDmy } from '@/core/modules/arconte/lib/format';
import { cuitProblem } from '@/core/lib/cuit';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';

export const AMOUNTS = ['netAmount', 'nonTaxedAmount', 'vatAmount', 'perceptionsAmount', 'totalAmount'];
export const DATES = ['issueDate', 'dueDate', 'caeDueDate'];

const labelled = (apiName: string, label: string) => (apiName === 'totalAmount' ? 'Total' : label);

/** Every datum of a document but its lines, in the order of the review screen. */
export const DATA_FIELDS = ARCONTE_FIELDS.filter(({ apiName }) => apiName !== 'lines').map(({ apiName, label }) => ({
  field: apiName,
  label: labelled(apiName, label),
}));

export const fieldLabel = labelled;

/** What is wrong with a value by itself; it may be printed like that, so it never stops anything. */
export function warningOf(field: string, value: string | undefined | null, foreign: boolean): string | undefined {
  if (!value?.trim() || (field !== 'buyerTaxId' && (field !== 'supplierTaxId' || foreign))) return undefined;
  return cuitProblem(value) ?? undefined;
}

/** A value as a person reads it. */
export function formatValue(field: string, value: string, currency: string | undefined | null): string {
  if (AMOUNTS.includes(field)) return formatMoney(value, currency);
  if (DATES.includes(field)) return isoToDmy(value) || value;
  if (field === 'documentType') return DOCUMENT_TYPE_LABEL[value] ?? value;
  if (field === 'supplierForeign') return value === 'true' ? 'Sí' : 'No';
  return value;
}
