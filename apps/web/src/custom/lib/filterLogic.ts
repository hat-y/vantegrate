// ---------------------------------------------------------------------------
// filterLogic.ts — lisp-like filterLogic wire + view filter trees.
//
// Mirrors bravik-back parse-filter-logic.ts / filter-tree.ts:
//   filterLogic=AND(1,OR(2,3))  with 1-based ordinals of filter[…] leaves
//   views.filters = { logic: 'and'|'or', clauses: leaf|tree }  (depth ≤ 2)
//
// The panel always exposes Y / O / Personalizada when there are 2+ criteria.
// The backend may still ignore `filterLogic` if FEATURE_FILTER_TREE_ENABLED
// is off (ops kill-switch); leaves remain field-keyed either way.
// ---------------------------------------------------------------------------

import type { FilterClauseDTO, ViewFiltersStored } from '@/custom/types/viewPreferences';
import {
  type ViewWireFilterClause,
  toViewWireFilters,
  fromViewWireOperator,
} from '@/custom/lib/filterOperators';

export const MAX_FILTER_LOGIC_DEPTH = 2;

export type FilterLogicMode = 'and' | 'or' | 'custom';

/** Ordinal tree as parseFilterLogic produces (numbers = leaf ids). */
export interface FilterLogicOrdinalTree {
  logic: 'and' | 'or';
  clauses: Array<number | FilterLogicOrdinalTree>;
}

/** Materialized tree stored in view_preferences.filters. */
export interface FilterTreeNode {
  logic: 'and' | 'or';
  clauses: Array<FilterTreeNode | ViewWireFilterClause>;
}

export function parseFilterLogic(input: string): FilterLogicOrdinalTree {
  const src = (input ?? '').trim();
  if (src.length === 0) throw new Error('MALFORMED: filterLogic is empty');
  const state = { pos: 0 };
  const tree = parseGroup(src, 1, state);
  while (state.pos < src.length) {
    if (!/\s/.test(src[state.pos]!)) {
      throw new Error(`TRAILING: unexpected trailing chars at ${state.pos}`);
    }
    state.pos++;
  }
  return tree;
}

export function serializeFilterLogic(tree: FilterLogicOrdinalTree): string {
  const head = tree.logic.toUpperCase();
  const body = tree.clauses
    .map((c) => (typeof c === 'number' ? String(c) : serializeFilterLogic(c)))
    .join(',');
  return `${head}(${body})`;
}

/** AND(1,2,…,n) — omit from URL (implicit). */
export function buildAllAndLogic(leafCount: number): FilterLogicOrdinalTree | null {
  if (leafCount < 1) return null;
  return {
    logic: 'and',
    clauses: Array.from({ length: leafCount }, (_, i) => i + 1),
  };
}

export function buildAllOrLogic(leafCount: number): FilterLogicOrdinalTree | null {
  if (leafCount < 1) return null;
  return {
    logic: 'or',
    clauses: Array.from({ length: leafCount }, (_, i) => i + 1),
  };
}

export function isImplicitAndLogic(
  logic: string | null | undefined,
  leafCount: number,
): boolean {
  if (!logic || !logic.trim()) return true;
  if (leafCount < 1) return true;
  try {
    const tree = parseFilterLogic(logic);
    const expected = buildAllAndLogic(leafCount);
    if (!expected) return true;
    return serializeFilterLogic(tree) === serializeFilterLogic(expected);
  } catch {
    return false;
  }
}

/**
 * What to put in `?filterLogic=`. Null/empty → omit param (AND implícito).
 * Pure AND of 1..n is also omitted.
 */
export function filterLogicForUrl(
  mode: FilterLogicMode,
  leafCount: number,
  customLisp: string,
): string | null {
  if (leafCount < 2) return null;
  if (mode === 'and') return null;
  if (mode === 'or') {
    const tree = buildAllOrLogic(leafCount);
    return tree ? serializeFilterLogic(tree) : null;
  }
  const trimmed = customLisp.trim();
  if (!trimmed) return null;
  // Validate before emitting.
  parseFilterLogic(trimmed);
  assertExactCitation(trimmed, leafCount);
  if (isImplicitAndLogic(trimmed, leafCount)) return null;
  return trimmed;
}

export function modeFromFilterLogic(
  logic: string | null | undefined,
  leafCount: number,
): FilterLogicMode {
  if (!logic?.trim() || isImplicitAndLogic(logic, leafCount)) return 'and';
  try {
    const orTree = buildAllOrLogic(leafCount);
    if (orTree && serializeFilterLogic(parseFilterLogic(logic)) === serializeFilterLogic(orTree)) {
      return 'or';
    }
  } catch {
    /* custom */
  }
  return 'custom';
}

export function assertExactCitation(logic: string, leafCount: number): void {
  const tree = parseFilterLogic(logic);
  const cited = new Set<number>();
  walkOrdinals(tree, (id) => {
    if (id < 1 || id > leafCount) {
      throw new Error(`OUT_OF_RANGE: leaf ${id} not in 1..${leafCount}`);
    }
    if (cited.has(id)) throw new Error(`DUPLICATE_LEAF: leaf ${id} cited twice`);
    cited.add(id);
  });
  for (let i = 1; i <= leafCount; i++) {
    if (!cited.has(i)) throw new Error(`UNCITED_LEAF: leaf ${i} is not cited`);
  }
}

/**
 * Map parse/citation errors to Spanish copy for the filter panel.
 * Internal codes stay on `Error.message` for tests and logs.
 */
export function describeFilterLogicError(err: unknown): string {
  const code = err instanceof Error ? err.message.split(':')[0]?.trim() ?? '' : '';
  switch (code) {
    case 'MALFORMED':
    case 'TRAILING':
    case 'BAD_LEAF':
    case 'EMPTY_GROUP':
    case 'UNKNOWN_LOGIC':
      return 'La expresión no es válida. Usá el formato AND(1,OR(2,3)).';
    case 'MAX_DEPTH':
      return 'Solo se permite un grupo anidado (por ejemplo AND(1,OR(2,3))).';
    case 'OUT_OF_RANGE':
      return 'Hay un número que no coincide con ninguna condición.';
    case 'DUPLICATE_LEAF':
      return 'Cada condición debe aparecer una sola vez en la expresión.';
    case 'UNCITED_LEAF':
      return 'Incluí todas las condiciones en la expresión (1, 2, 3…).';
    default:
      return 'Revisá la lógica de filtros e intentá de nuevo.';
  }
}

/** Leaves → view filters for POST/PATCH.
 *  Implicit AND (no / pure AND filterLogic) → legacy flat array so backs
 *  without FiltersPreferenceDualSchema still accept the payload.
 *  OR / custom → tree `{ logic, clauses }` (requires filter-tree back).
 */
export function toViewFilterTree(
  clauses: FilterClauseDTO[],
  filterLogic: string | null | undefined,
): ViewFiltersStored {
  const leaves = toViewWireFilters(clauses);
  if (leaves.length === 0) return [];
  if (!filterLogic?.trim() || isImplicitAndLogic(filterLogic, leaves.length)) {
    return leaves;
  }
  const ordinal = parseFilterLogic(filterLogic);
  assertExactCitation(filterLogic, leaves.length);
  return materializeOrdinalTree(ordinal, leaves);
}

/** View filters (array or tree) → URL clauses + optional filterLogic. */
export function fromViewFilters(stored: unknown): {
  clauses: FilterClauseDTO[];
  filterLogic: string | null;
} {
  if (stored == null) return { clauses: [], filterLogic: null };
  if (Array.isArray(stored)) {
    return {
      clauses: stored.map(leafToUrlClause),
      filterLogic: null,
    };
  }
  if (typeof stored === 'object' && stored !== null && 'logic' in stored) {
    const tree = stored as FilterTreeNode;
    const leaves = flattenTreeLeaves(tree);
    const clauses = leaves.map(leafToUrlClause);
    const ordinal = treeToOrdinal(tree, leaves);
    const logic = serializeFilterLogic(ordinal);
    return {
      clauses,
      filterLogic: isImplicitAndLogic(logic, clauses.length) ? null : logic,
    };
  }
  return { clauses: [], filterLogic: null };
}

export function sameFilterTrees(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeForCompare(a)) === JSON.stringify(normalizeForCompare(b));
}

function normalizeForCompare(stored: unknown): FilterTreeNode {
  if (Array.isArray(stored)) return { logic: 'and', clauses: stored as ViewWireFilterClause[] };
  if (stored && typeof stored === 'object' && 'logic' in stored) {
    return stored as FilterTreeNode;
  }
  return { logic: 'and', clauses: [] };
}

function leafToUrlClause(leaf: {
  field: string;
  operator: string;
  value: unknown;
}): FilterClauseDTO {
  let value: unknown = leaf.value;
  if (Array.isArray(value)) value = value.map(String).join(',');
  else if (value !== null && value !== undefined && typeof value !== 'string') {
    value = String(value);
  }
  return {
    field: leaf.field,
    operator: fromViewWireOperator(leaf.operator),
    value,
  };
}

function flattenTreeLeaves(node: FilterTreeNode): ViewWireFilterClause[] {
  const out: ViewWireFilterClause[] = [];
  for (const c of node.clauses) {
    if (c && typeof c === 'object' && 'logic' in c) {
      out.push(...flattenTreeLeaves(c as FilterTreeNode));
    } else {
      out.push(c as ViewWireFilterClause);
    }
  }
  return out;
}

function treeToOrdinal(
  node: FilterTreeNode,
  leaves: ViewWireFilterClause[],
): FilterLogicOrdinalTree {
  const indexOf = (leaf: ViewWireFilterClause): number => {
    const i = leaves.indexOf(leaf);
    return i >= 0 ? i + 1 : 1;
  };
  return {
    logic: node.logic,
    clauses: node.clauses.map((c) => {
      if (c && typeof c === 'object' && 'logic' in c) {
        return treeToOrdinal(c as FilterTreeNode, leaves);
      }
      return indexOf(c as ViewWireFilterClause);
    }),
  };
}

function materializeOrdinalTree(
  node: FilterLogicOrdinalTree,
  leaves: ViewWireFilterClause[],
): FilterTreeNode {
  return {
    logic: node.logic,
    clauses: node.clauses.map((c) => {
      if (typeof c === 'number') {
        const leaf = leaves[c - 1];
        if (!leaf) throw new Error(`OUT_OF_RANGE: leaf ${c}`);
        return leaf;
      }
      return materializeOrdinalTree(c, leaves);
    }),
  };
}

function walkOrdinals(
  node: FilterLogicOrdinalTree,
  visit: (id: number) => void,
): void {
  for (const c of node.clauses) {
    if (typeof c === 'number') visit(c);
    else walkOrdinals(c, visit);
  }
}

function parseGroup(
  src: string,
  depth: number,
  state: { pos: number },
): FilterLogicOrdinalTree {
  if (depth > MAX_FILTER_LOGIC_DEPTH) {
    throw new Error(`MAX_DEPTH: exceeds max depth of ${MAX_FILTER_LOGIC_DEPTH}`);
  }
  skipWs(src, state);
  const headStart = state.pos;
  while (state.pos < src.length && /[A-Za-z]/.test(src[state.pos]!)) state.pos++;
  const head = src.slice(headStart, state.pos).toUpperCase();
  if (head !== 'AND' && head !== 'OR') {
    throw new Error(`UNKNOWN_LOGIC: unknown operator "${head || '(empty)'}"`);
  }
  skipWs(src, state);
  if (src[state.pos] !== '(') {
    throw new Error(`MALFORMED: expected '(' after ${head}`);
  }
  state.pos++;
  const clauses: Array<number | FilterLogicOrdinalTree> = [];
  while (true) {
    skipWs(src, state);
    if (src[state.pos] === ')') {
      state.pos++;
      break;
    }
    if (clauses.length > 0) {
      if (src[state.pos] !== ',') {
        throw new Error(`MALFORMED: expected ',' in ${head}(...)`);
      }
      state.pos++;
      skipWs(src, state);
    }
    if (state.pos >= src.length) {
      throw new Error(`MALFORMED: unexpected end inside ${head}(...)`);
    }
    if (/[A-Za-z]/.test(src[state.pos]!)) {
      clauses.push(parseGroup(src, depth + 1, state));
    } else {
      clauses.push(parseLeaf(src, state));
    }
  }
  if (clauses.length === 0) {
    throw new Error(`EMPTY_GROUP: ${head}() must contain at least one clause`);
  }
  return { logic: head.toLowerCase() as 'and' | 'or', clauses };
}

function parseLeaf(src: string, state: { pos: number }): number {
  if (state.pos >= src.length || !/[0-9]/.test(src[state.pos]!)) {
    throw new Error(`BAD_LEAF: expected ordinal at ${state.pos}`);
  }
  const start = state.pos;
  while (state.pos < src.length && /[0-9]/.test(src[state.pos]!)) state.pos++;
  const raw = src.slice(start, state.pos);
  if (raw.length > 1 && raw.startsWith('0')) {
    throw new Error(`BAD_LEAF: leading zeros not allowed: "${raw}"`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`BAD_LEAF: invalid leaf id "${raw}"`);
  }
  return n;
}

function skipWs(src: string, state: { pos: number }): void {
  while (state.pos < src.length && /\s/.test(src[state.pos]!)) state.pos++;
}
