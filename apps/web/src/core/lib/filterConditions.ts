/**
 * The conditions of a list filter as a person reads them, and the ones a list cannot apply. A
 * condition is never named by its field name or its operator.
 */

import type { FieldDefinition } from '@/core/types/customObjects';
import { clauseToCriterion, operatorChipLabel, operatorsForField } from './filterOperators';
import { filterWords } from './filterWords';
import { displayFieldLabel } from './registry/entityLabels';
import type { FilterClause } from './listParams';

/** What the records API answers when the filters themselves are what is wrong. */
const FILTER_CODES = new Set([
  'INVALID_FILTER_KEY',
  'INVALID_FILTER_OPERATOR',
  'INVALID_FILTER_OPERATOR_FOR_KIND',
  'INVALID_FILTER_VALUE',
  'MAX_DEPTH',
  'UNKNOWN_LOGIC',
  'MALFORMED',
  'TRAILING',
  'EMPTY_GROUP',
  'BAD_LEAF',
  'OUT_OF_RANGE',
  'DUPLICATE_LEAF',
  'UNCITED_LEAF',
]);

export function isFilterError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && FILTER_CODES.has(code);
}

const UNKNOWN_FIELD = 'Condición sobre un campo que no existe o no podés ver';

function fits(field: FieldDefinition | undefined, clause: FilterClause): boolean {
  if (!field) return false;
  const { operator } = clauseToCriterion(clause, 0);
  return operatorsForField(field).some((o) => o.value === operator);
}

/** What the chip of one condition says. */
export function conditionText(
  field: FieldDefinition | undefined,
  clause: FilterClause,
  options?: ReadonlyArray<{ value: string; label: string }>,
): string {
  if (!field) return UNKNOWN_FIELD;
  const label = displayFieldLabel(field);
  if (!fits(field, clause)) return `${label}: condición que no se puede aplicar`;
  const criterion = clauseToCriterion(clause, 0);
  const operator = operatorChipLabel(field.kind, criterion.operator);
  const value = filterWords(field, criterion.operator, criterion.value, options);
  return value ? `${label} ${operator} ${value}` : `${label} ${operator}`;
}

/**
 * The conditions to take away after the server refused the filters: those that are wrong on their
 * face, or all of them when only the server can tell (a value, the logic).
 */
export function conditionsAtFault(clauses: FilterClause[], fields: ReadonlyArray<FieldDefinition>) {
  const found = clauses.filter((c) => !fits(fields.find((f) => f.apiName === c.field), c));
  const named = found.length > 0;
  return {
    kept: named ? clauses.filter((c) => !found.includes(c)) : [],
    action: found.length === 1 ? 'Quitar la condición' : found.length > 1 ? 'Quitar las condiciones' : 'Quitar los filtros',
    detail: found.some((c) => !fields.some((f) => f.apiName === c.field))
      ? 'Una condición usa un campo que no existe o que no podés ver.'
      : 'Revisá la comparación y el valor de sus condiciones.',
  };
}
