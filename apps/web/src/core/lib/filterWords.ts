/**
 * The values of a filter as a person reads and types them: the label of an option, the name of a
 * reference, a day as dd/mm/yyyy, and money in units though the server keeps it in cents.
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import { operatorArity } from './filterOperators';
import { isMoneyCents } from './registry/defaultListColumns';
import { labelForPicklistValue } from './registry/picklistLabels';

export function isCentsField(field: FieldDefinition): boolean {
  return isMoneyCents(field) || (field.config as { moneyCents?: boolean } | null)?.moneyCents === true;
}

const each = (value: string, change: (part: string) => string) =>
  value
    .split(',')
    .map((part) => {
      const number = Number(part);
      return part.trim() && Number.isFinite(number) ? change(part.trim()) : part;
    })
    .join(',');

/** What the person typed, as the server keeps it. */
export function toCents(value: string): string {
  return each(value, (part) => String(Math.round(Number(part) * 100)));
}

export function fromCents(value: string): string {
  return each(value, (part) => String(Number(part) / 100));
}

function word(field: FieldDefinition, value: string, options?: ReadonlyArray<{ value: string; label: string }>): string {
  const named = options?.find((o) => o.value === value)?.label;
  if (named !== undefined) return named;
  if (field.kind === 'picklist') return labelForPicklistValue(field, value);
  if (field.kind === 'boolean') return value === 'true' ? 'Sí' : 'No';
  if (field.kind === 'date') return value.replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, '$3/$2/$1');
  if (isCentsField(field) && value !== '' && Number.isFinite(Number(value))) {
    return (Number(value) / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return value;
}

/** The value of one condition as its chip says it; empty when the operator takes none. */
export function filterWords(
  field: FieldDefinition | undefined,
  operator: string,
  value: string,
  options?: ReadonlyArray<{ value: string; label: string }>,
): string {
  const arity = operatorArity(field?.kind ?? 'text', operator);
  if (arity === 'none') return '';
  const parts = arity === 'single' ? [value] : value.split(',');
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (field ? word(field, part, options) : part))
    .join(arity === 'range' ? ' y ' : ', ');
}
