import { DOCUMENT_TYPE_LABEL } from '@/core/modules/arconte/lib/contract';
import { formatMoney, formatNumber, isoToDmy } from '@/core/modules/arconte/lib/format';
import { formatUsd } from '@/core/modules/vantios/setup/money';
import { microToCents } from '@/core/modules/vantios/setup/usageMath';
import { cuitProblem } from '@/core/lib/cuit';
import { ARCONTE_FIELDS } from '@/core/setup/permissions/arconteFields';

export const NOT_READ = 'No lo leyó';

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

/** What two writings of a datum share when one of them comes from a fiscal QR code. */
function qrKey(field: string, value: string): string {
  const text = value.trim();
  if (field === 'supplierTaxId' || field === 'buyerTaxId') return text.replace(/\D/g, '');
  if (field === 'pointOfSale' || field === 'documentNumber') return text.replace(/\D/g, '').replace(/^0+/, '');
  // A credit note subtracts, whichever sign its total was written with.
  if (field === 'totalAmount') return String(Math.abs(Number(text)));
  if (AMOUNTS.includes(field)) return String(Number(text));
  if (field === 'letter' || field === 'currency') return text.toUpperCase();
  return text;
}

/**
 * Whether a right answer says something else than the QR, an empty one included. `undefined` is a
 * text nobody understood: it has its own error and is not reported twice.
 */
export function disagrees(field: string, value: string | null | undefined, accepts: string[]): boolean {
  if (value === undefined || accepts.length === 0) return false;
  if (!value?.trim()) return true;
  return !accepts.some((accepted) => qrKey(field, accepted) === qrKey(field, value));
}

/** A value as a person reads it. */
export function formatValue(field: string, value: string, currency: string | undefined | null): string {
  if (AMOUNTS.includes(field)) return formatMoney(value, currency);
  if (DATES.includes(field)) return isoToDmy(value) || value;
  if (field === 'documentType') return DOCUMENT_TYPE_LABEL[value] ?? value;
  if (field === 'supplierForeign') return value === 'true' ? 'Sí' : 'No';
  return value;
}

/** The name of a datum from its key; `lines` is one more. */
export const labelOf = (field: string) =>
  fieldLabel(field, ARCONTE_FIELDS.find((f) => f.apiName === field)?.label ?? field);

/** Type, letter and number of a voucher. */
export function voucherOf(c: {
  documentType?: string;
  letter?: string;
  pointOfSale?: string;
  documentNumber?: string;
}): string {
  const number = [c.pointOfSale, c.documentNumber].filter(Boolean).join('-');
  return [c.documentType ? (DOCUMENT_TYPE_LABEL[c.documentType] ?? c.documentType) : null, c.letter, number]
    .filter(Boolean)
    .join(' ');
}

/** Micro-USD with four decimals: a reading costs fractions of a cent. */
export function formatMicroUsd(micro: number): string {
  if (micro > 0 && micro < 100) return 'Menos de US$ 0,0001';
  const units = Math.round(micro / 100);
  return `US$ ${formatNumber(Math.floor(units / 10_000), 0, 0)},${String(units % 10_000).padStart(4, '0')}`;
}

/** What something cost in all, telling the readings nobody gave a cost for: they are not free. */
export function formatSpent(micro: number, unknown: number): string {
  if (micro === 0 && unknown > 0) return 'Sin costo informado';
  const money = micro > 0 && micro < 5_000 ? 'Menos de US$ 0,01' : formatUsd(microToCents(micro));
  if (unknown === 0) return money;
  return `${money} y ${unknown} ${unknown === 1 ? 'lectura' : 'lecturas'} sin costo informado`;
}
