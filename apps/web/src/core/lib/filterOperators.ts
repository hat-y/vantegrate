// ---------------------------------------------------------------------------
// filterOperators.ts — operator vocabulary + wire encoding for the entity
// list filter panel.
//
// The per-kind matrix mirrors the backend's
// `bravik-back/src/modules/custom-objects/filter-operators.ts`
// (OPERATORS_FOR_KIND). Offering an operator the backend rejects surfaces as a
// 422 INVALID_FILTER_OPERATOR_FOR_KIND, so the two lists must stay in sync.
//
// Three encoding rules are load-bearing and easy to regress:
//
//   1. `eq` is implicit. It travels as a bare `filter[<apiName>]=<value>`;
//      the backend's OPERATOR_SUFFIXES has no `eq`, so `filter[x__eq]` is a
//      422. Every other operator keeps its `__<op>` suffix.
//   2. `like` runs as a bare SQL ILIKE with no wildcards added server-side,
//      so "contiene" only contains when the frontend sends `%value%`.
//   3. `null` is one wire operator carrying two panel operators: it requires
//      the literal value `true` (IS NULL) or `false` (IS NOT NULL).
//
// AND by default; with 2+ criteria the panel can emit filterLogic (lisp).
// See filterLogic.ts and docs/filters-or-phase2.md.
// ---------------------------------------------------------------------------

import type { FieldDefinition } from '@/core/types/customObjects';
import type { FilterClauseDTO, FilterOperator } from '@/core/types/viewPreferences';

/**
 * Operators the panel offers. `__notnull` is panel-only sugar: it rides the
 * `__null` wire operator with the value `false`.
 */
export type PanelOperator = FilterOperator | '__notnull';

/** How many value inputs an operator needs. */
export type OperatorArity = 'none' | 'single' | 'range' | 'list';

export interface OperatorSpec {
  value: PanelOperator;
  /** Panel label — reads as a sentence after the field name. */
  label: string;
  /** Compact label for the applied-filter chips. */
  chipLabel: string;
  arity: OperatorArity;
}

const EQ: OperatorSpec = { value: '__eq', label: 'es igual a', chipLabel: '=', arity: 'single' };
const LIKE: OperatorSpec = {
  value: '__like',
  label: 'contiene',
  chipLabel: 'contiene',
  arity: 'single',
};
const IN: OperatorSpec = {
  value: '__in',
  label: 'es alguno de',
  chipLabel: 'alguno de',
  arity: 'list',
};
const GT: OperatorSpec = { value: '__gt', label: 'es mayor que', chipLabel: '>', arity: 'single' };
const GTE: OperatorSpec = {
  value: '__gte',
  label: 'es mayor o igual que',
  chipLabel: '≥',
  arity: 'single',
};
const LT: OperatorSpec = { value: '__lt', label: 'es menor que', chipLabel: '<', arity: 'single' };
const LTE: OperatorSpec = {
  value: '__lte',
  label: 'es menor o igual que',
  chipLabel: '≤',
  arity: 'single',
};
const BETWEEN: OperatorSpec = {
  value: '__between',
  label: 'está entre',
  chipLabel: 'entre',
  arity: 'range',
};
const IS_NULL: OperatorSpec = {
  value: '__null',
  label: 'está vacío',
  chipLabel: 'está vacío',
  arity: 'none',
};
const IS_NOT_NULL: OperatorSpec = {
  value: '__notnull',
  label: 'no está vacío',
  chipLabel: 'no está vacío',
  arity: 'none',
};

const DATE_EQ: OperatorSpec = { ...EQ, label: 'es el' };
const DATE_GT: OperatorSpec = { ...GT, label: 'es posterior a', chipLabel: 'después de' };
const DATE_GTE: OperatorSpec = { ...GTE, label: 'es esa fecha o posterior' };
const DATE_LT: OperatorSpec = { ...LT, label: 'es anterior a', chipLabel: 'antes de' };
const DATE_LTE: OperatorSpec = { ...LTE, label: 'es esa fecha o anterior' };

/**
 * Operators offered per field kind, ordered by expected use — the first entry
 * is what a new criterion starts on.
 */
const OPERATORS_BY_KIND: Record<string, OperatorSpec[]> = {
  text: [LIKE, EQ, IN, IS_NULL, IS_NOT_NULL],
  number: [EQ, GT, GTE, LT, LTE, BETWEEN, IN, IS_NULL, IS_NOT_NULL],
  date: [DATE_EQ, DATE_GT, DATE_GTE, DATE_LT, DATE_LTE, BETWEEN, IS_NULL, IS_NOT_NULL],
  boolean: [EQ, IS_NULL, IS_NOT_NULL],
  picklist: [EQ, IN, IS_NULL, IS_NOT_NULL],
  lookup: [EQ, IN, IS_NULL, IS_NOT_NULL],
  link: [EQ, IN, IS_NULL, IS_NOT_NULL],
};

/** Kinds with no meaningful predicate in the list surface. */
const UNFILTERABLE_KINDS = new Set(['image', 'array']);

export function isFilterableField(field: Pick<FieldDefinition, 'kind'>): boolean {
  return !UNFILTERABLE_KINDS.has(field.kind) && OPERATORS_BY_KIND[field.kind] !== undefined;
}

export function operatorsForKind(kind: string): OperatorSpec[] {
  return OPERATORS_BY_KIND[kind] ?? [EQ];
}

/** A counted column is never empty, so it is not asked whether it is. */
export function operatorsForField(field: Pick<FieldDefinition, 'kind' | 'config'>): OperatorSpec[] {
  const operators = operatorsForKind(field.kind);
  return (field.config as { counted?: boolean } | null)?.counted
    ? operators.filter((o) => o.value !== '__null' && o.value !== '__notnull')
    : operators;
}

export function defaultOperatorForKind(kind: string): PanelOperator {
  return operatorsForKind(kind)[0]?.value ?? '__eq';
}

export function operatorSpec(kind: string, operator: string): OperatorSpec | undefined {
  return operatorsForKind(kind).find((o) => o.value === operator);
}

export function operatorArity(kind: string, operator: string): OperatorArity {
  return operatorSpec(kind, operator)?.arity ?? 'single';
}

export function operatorChipLabel(kind: string, operator: string): string {
  return operatorSpec(kind, operator)?.chipLabel ?? operator.replace(/^__/, '');
}

// ─── Criterion model ────────────────────────────────────────────────────────

/**
 * One panel row. `value` is always the human-facing string: a single value, a
 * `from,to` pair for `range`, or a comma-separated list for `list`. The wire
 * encoding (wildcards, null booleans) is applied only on the way out.
 */
export interface FilterCriterion {
  id: string;
  field: string;
  operator: PanelOperator;
  value: string;
}

/**
 * A criterion only reaches the URL when its value is complete: `none` needs
 * no value, `range` needs both ends, everything else needs one. Incomplete
 * rows stay in the panel without filtering the list.
 */
export function isCriterionComplete(kind: string, operator: string, value: string): boolean {
  const arity = operatorArity(kind, operator);
  if (arity === 'none') return true;
  if (arity === 'range') {
    const [from, to] = value.split(',');
    return Boolean(from?.trim()) && Boolean(to?.trim());
  }
  return value.trim().length > 0;
}

/** Wrap a `like` pattern in wildcards unless the user wrote their own. */
function toLikePattern(value: string): string {
  return value.includes('%') ? value : `%${value}%`;
}

/** Strip the wildcards we added so the panel shows what the user typed. */
function fromLikePattern(value: string): string {
  const match = /^%(.*)%$/.exec(value);
  return match ? match[1]! : value;
}

/** Encode a completed criterion into its `{ field, operator, value }` wire form. */
export function criterionToClause(criterion: FilterCriterion): FilterClauseDTO {
  const { field, operator, value } = criterion;
  if (operator === '__null') return { field, operator: '__null', value: 'true' };
  if (operator === '__notnull') return { field, operator: '__null', value: 'false' };
  if (operator === '__like') return { field, operator: '__like', value: toLikePattern(value.trim()) };
  return { field, operator, value: value.trim() };
}

/** Decode a URL clause back into a panel criterion. */
export function clauseToCriterion(clause: FilterClauseDTO, index: number): FilterCriterion {
  const raw = typeof clause.value === 'string' ? clause.value : String(clause.value ?? '');
  const id = `${clause.field}-${clause.operator}-${index}`;
  if (clause.operator === '__null') {
    return {
      id,
      field: clause.field,
      operator: raw === 'false' ? '__notnull' : '__null',
      value: '',
    };
  }
  if (clause.operator === '__like') {
    return { id, field: clause.field, operator: '__like', value: fromLikePattern(raw) };
  }
  return { id, field: clause.field, operator: clause.operator as PanelOperator, value: raw };
}

/** Human-readable value for a chip. Empty for the arity-`none` operators. */
export function criterionValueLabel(kind: string, operator: string, value: string): string {
  const arity = operatorArity(kind, operator);
  if (arity === 'none') return '';
  if (arity === 'range') {
    const [from = '', to = ''] = value.split(',');
    return `${from.trim()} y ${to.trim()}`;
  }
  if (arity === 'list') {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .join(', ');
  }
  return value.trim();
}

// ─── view_preferences wire (backend Zod FilterClauseSchema) ─────────────────
//
// The list URL uses `__like` / bare `eq`. The views API stores the same
// operators WITHOUT the `__` prefix (`like`, `eq`, …) and requires `in` /
// `between` values as arrays. Sending URL-shaped clauses yields 422
// VIEW_VALUE_INVALID / VIEW_FIELD_UNKNOWN (synthetic `q` is not a field).

const VIEW_WIRE_OPERATORS = new Set([
  'eq',
  'gt',
  'lt',
  'gte',
  'lte',
  'in',
  'between',
  'like',
  'null',
]);

export type ViewWireOperator =
  | 'eq'
  | 'gt'
  | 'lt'
  | 'gte'
  | 'lte'
  | 'in'
  | 'between'
  | 'like'
  | 'null';

export interface ViewWireFilterClause {
  field: string;
  operator: ViewWireOperator;
  value: unknown;
}

/** Strip a leading `__` so `__like` → `like`. Unknown suffixes fall back to eq. */
export function toViewWireOperator(urlOperator: string): ViewWireOperator {
  const bare = (urlOperator.replace(/^__/, '') || 'eq').toLowerCase();
  return VIEW_WIRE_OPERATORS.has(bare) ? (bare as ViewWireOperator) : 'eq';
}

/** URL / panel operator from a view wire operator. */
export function fromViewWireOperator(wire: string): FilterOperator {
  const bare = wire.replace(/^__/, '');
  const withPrefix = `__${bare}` as FilterOperator;
  return withPrefix;
}

/**
 * Convert URL filter clauses into the shape PATCH/POST /views accepts.
 * Drops the synthetic `q` clause — search is not a schema field and the
 * backend rejects it with VIEW_FIELD_UNKNOWN.
 */
export function toViewWireFilters(clauses: FilterClauseDTO[]): ViewWireFilterClause[] {
  const out: ViewWireFilterClause[] = [];
  for (const clause of clauses) {
    if (clause.field === 'q') continue;
    const operator = toViewWireOperator(clause.operator);
    let value: unknown = clause.value;
    if (operator === 'in' || operator === 'between') {
      if (typeof value === 'string') {
        value = value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      } else if (!Array.isArray(value)) {
        value = value == null || value === '' ? [] : [value];
      }
    }
    out.push({ field: clause.field, operator, value });
  }
  return out;
}

/** Convert saved view filters back into URL/panel FilterClauseDTO shape. */
export function fromViewWireFilters(
  clauses: Array<{ field: string; operator: string; value: unknown }>,
): FilterClauseDTO[] {
  return clauses.map((clause) => {
    const operator = fromViewWireOperator(clause.operator);
    let value: unknown = clause.value;
    if (Array.isArray(value)) value = value.map(String).join(',');
    else if (value !== null && value !== undefined && typeof value !== 'string') {
      value = String(value);
    }
    return { field: clause.field, operator, value };
  });
}

/**
 * Encode a view/URL clause as the `filter` map key listRecords expects:
 * bare field for eq, `field__op` otherwise. Arrays become CSV.
 */
export function clauseToListFilterEntry(clause: {
  field: string;
  operator: string;
  value: unknown;
}): { key: string; value: string } | null {
  const op = toViewWireOperator(clause.operator);
  const raw = Array.isArray(clause.value)
    ? clause.value.map(String).join(',')
    : clause.value == null
      ? ''
      : String(clause.value);
  if (op !== 'null' && raw === '') return null;
  const key = op === 'eq' ? clause.field : `${clause.field}__${op}`;
  return { key, value: op === 'null' ? (raw || 'true') : raw };
}
