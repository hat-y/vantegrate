// @vitest-environment node
// Flat UI filters <-> the Rust filter tree {logic, clauses}.
import { describe, it, expect } from 'vitest';
import {
  filtersToTree,
  treeToFlatFilters,
  viewEtag,
  type FilterClauseDTO,
} from '@/custom/types/viewPreferences';

const a: FilterClauseDTO = { field: 'Name', operator: 'like', value: '%a%' };
const b: FilterClauseDTO = { field: 'Status', operator: 'eq', value: 'open' };
const c: FilterClauseDTO = { field: 'Amount', operator: 'between', value: ['1', '2'] };

describe('view filter tree conversion', () => {
  it('a flat list becomes AND of its clauses', () => {
    expect(filtersToTree([a, b])).toEqual({ logic: 'and', clauses: [a, b] });
  });

  it('an empty flat list becomes an empty AND tree', () => {
    expect(filtersToTree([])).toEqual({ logic: 'and', clauses: [] });
  });

  it('a tree passes through unchanged', () => {
    const tree = { logic: 'or' as const, clauses: [a, { logic: 'and' as const, clauses: [b, c] }] };
    expect(filtersToTree(tree)).toEqual(tree);
  });

  it('round-trips flat -> tree -> flat without losing clauses or order', () => {
    const flat = [a, b, c];
    expect(treeToFlatFilters(filtersToTree(flat)!)).toEqual(flat);
  });

  it('flattens an AND tree with nested AND groups (still pure AND)', () => {
    const tree = { logic: 'and' as const, clauses: [a, { logic: 'and' as const, clauses: [b, c] }] };
    expect(treeToFlatFilters(tree)).toEqual([a, b, c]);
  });

  it('refuses to flatten an OR tree (would change meaning)', () => {
    expect(treeToFlatFilters({ logic: 'or', clauses: [a, b] })).toBeNull();
    expect(
      treeToFlatFilters({ logic: 'and', clauses: [a, { logic: 'or', clauses: [b, c] }] }),
    ).toBeNull();
  });

  it('rejects unknown shapes instead of guessing', () => {
    expect(filtersToTree(null)).toBeNull();
    expect(filtersToTree('x')).toBeNull();
    expect(filtersToTree({ logic: 'xor', clauses: [] })).toBeNull();
    expect(filtersToTree({ logic: 'and', clauses: 'nope' })).toBeNull();
    expect(filtersToTree([{ field: 'a' }])).toBeNull();
    expect(filtersToTree({ logic: 'and', clauses: [{ nope: 1 }] })).toBeNull();
  });

  it('formats the strong ETag Rust expects', () => {
    expect(viewEtag(7)).toBe('"7"');
  });
});
