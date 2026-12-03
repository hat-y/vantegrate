// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  parseFilterLogic,
  serializeFilterLogic,
  filterLogicForUrl,
  toViewFilterTree,
  fromViewFilters,
  modeFromFilterLogic,
  assertExactCitation,
  describeFilterLogicError,
} from '@/custom/lib/filterLogic';

describe('parseFilterLogic / serializeFilterLogic', () => {
  it('round-trips AND(1,OR(2,3))', () => {
    const tree = parseFilterLogic('AND(1,OR(2,3))');
    expect(tree).toEqual({
      logic: 'and',
      clauses: [1, { logic: 'or', clauses: [2, 3] }],
    });
    expect(serializeFilterLogic(tree)).toBe('AND(1,OR(2,3))');
  });

  it('rejects depth > 2', () => {
    expect(() => parseFilterLogic('AND(1,OR(2,AND(3,4)))')).toThrow(/MAX_DEPTH/);
  });
});

describe('filterLogicForUrl', () => {
  it('omits pure AND', () => {
    expect(filterLogicForUrl('and', 3, '')).toBeNull();
  });

  it('emits OR(1,2,3)', () => {
    expect(filterLogicForUrl('or', 3, '')).toBe('OR(1,2,3)');
  });

  it('emits custom when valid', () => {
    expect(filterLogicForUrl('custom', 3, 'AND(1,OR(2,3))')).toBe('AND(1,OR(2,3))');
  });

  it('rejects custom that skips a leaf', () => {
    expect(() => filterLogicForUrl('custom', 3, 'AND(1,2)')).toThrow(/UNCITED/);
  });
});

describe('toViewFilterTree / fromViewFilters', () => {
  const clauses = [
    { field: 'status', operator: '__eq', value: 'activo' },
    { field: 'Name', operator: '__like', value: '%a%' },
    { field: 'email', operator: '__null', value: 'true' },
  ];

  it('writes a legacy flat array when there is no filterLogic (AND implícito)', () => {
    expect(toViewFilterTree(clauses, null)).toEqual([
      { field: 'status', operator: 'eq', value: 'activo' },
      { field: 'Name', operator: 'like', value: '%a%' },
      { field: 'email', operator: 'null', value: 'true' },
    ]);
  });

  it('writes a flat array for pure AND(1,2,3) as well', () => {
    expect(toViewFilterTree(clauses, 'AND(1,2,3)')).toEqual([
      { field: 'status', operator: 'eq', value: 'activo' },
      { field: 'Name', operator: 'like', value: '%a%' },
      { field: 'email', operator: 'null', value: 'true' },
    ]);
  });

  it('materializes nested logic', () => {
    expect(toViewFilterTree(clauses, 'AND(1,OR(2,3))')).toEqual({
      logic: 'and',
      clauses: [
        { field: 'status', operator: 'eq', value: 'activo' },
        {
          logic: 'or',
          clauses: [
            { field: 'Name', operator: 'like', value: '%a%' },
            { field: 'email', operator: 'null', value: 'true' },
          ],
        },
      ],
    });
  });

  it('flattens a stored tree back to clauses + filterLogic', () => {
    const tree = toViewFilterTree(clauses, 'OR(1,2,3)');
    const back = fromViewFilters(tree);
    expect(back.clauses).toHaveLength(3);
    expect(back.filterLogic).toBe('OR(1,2,3)');
  });

  it('reads a legacy flat array', () => {
    const back = fromViewFilters([
      { field: 'status', operator: 'eq', value: 'activo' },
    ]);
    expect(back.clauses).toEqual([
      { field: 'status', operator: '__eq', value: 'activo' },
    ]);
    expect(back.filterLogic).toBeNull();
  });
});

describe('modeFromFilterLogic', () => {
  it('detects and / or / custom', () => {
    expect(modeFromFilterLogic(null, 2)).toBe('and');
    expect(modeFromFilterLogic('OR(1,2)', 2)).toBe('or');
    expect(modeFromFilterLogic('AND(1,OR(2,3))', 3)).toBe('custom');
  });
});

describe('assertExactCitation', () => {
  it('accepts a full citation', () => {
    expect(() => assertExactCitation('AND(1,2)', 2)).not.toThrow();
  });
});

describe('describeFilterLogicError', () => {
  it('maps known codes to Spanish recovery copy', () => {
    expect(describeFilterLogicError(new Error('MALFORMED: expected ('))).toMatch(/formato AND/i);
    expect(describeFilterLogicError(new Error('MAX_DEPTH: exceeds'))).toMatch(/grupo anidado/i);
    expect(describeFilterLogicError(new Error('OUT_OF_RANGE: leaf 9'))).toMatch(/no coincide/i);
    expect(describeFilterLogicError(new Error('DUPLICATE_LEAF: leaf 1'))).toMatch(/una sola vez/i);
    expect(describeFilterLogicError(new Error('UNCITED_LEAF: leaf 2'))).toMatch(/todas las condiciones/i);
  });

  it('falls back without exposing raw codes', () => {
    const msg = describeFilterLogicError(new Error('SOMETHING_ELSE: boom'));
    expect(msg).toMatch(/Revisá la lógica/i);
    expect(msg).not.toMatch(/SOMETHING_ELSE/);
  });
});
