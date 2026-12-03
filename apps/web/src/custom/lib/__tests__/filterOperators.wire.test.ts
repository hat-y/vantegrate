// @vitest-environment node
// ---------------------------------------------------------------------------
// filterOperators.wire.test.ts — view_preferences wire encoding.
//
// The list URL speaks `__like` / bare eq; PATCH /views speaks `like` / `eq`
// and wants arrays for in/between. These tests pin the conversion that stops
// the 422 VIEW_VALUE_INVALID / VIEW_FIELD_UNKNOWN storms.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import {
  toViewWireFilters,
  fromViewWireFilters,
  toViewWireOperator,
  clauseToListFilterEntry,
} from '@/custom/lib/filterOperators';

describe('toViewWireOperator', () => {
  it('strips the __ prefix', () => {
    expect(toViewWireOperator('__like')).toBe('like');
    expect(toViewWireOperator('__eq')).toBe('eq');
    expect(toViewWireOperator('eq')).toBe('eq');
    expect(toViewWireOperator('')).toBe('eq');
  });
});

describe('toViewWireFilters', () => {
  it('converts URL clauses to bare operators', () => {
    expect(
      toViewWireFilters([
        { field: 'Name', operator: '__like', value: '%acme%' },
        { field: 'status', operator: '__eq', value: 'activo' },
      ]),
    ).toEqual([
      { field: 'Name', operator: 'like', value: '%acme%' },
      { field: 'status', operator: 'eq', value: 'activo' },
    ]);
  });

  it('splits CSV into arrays for in / between', () => {
    expect(
      toViewWireFilters([
        { field: 'status', operator: '__in', value: 'activo,inactivo' },
        { field: 'stock', operator: '__between', value: '1,10' },
      ]),
    ).toEqual([
      { field: 'status', operator: 'in', value: ['activo', 'inactivo'] },
      { field: 'stock', operator: 'between', value: ['1', '10'] },
    ]);
  });

  it('drops the synthetic q field the backend rejects', () => {
    expect(
      toViewWireFilters([
        { field: 'q', operator: '__like', value: 'bomba' },
        { field: 'Name', operator: '__like', value: '%x%' },
      ]),
    ).toEqual([{ field: 'Name', operator: 'like', value: '%x%' }]);
  });

  it('keeps null true/false string values', () => {
    expect(
      toViewWireFilters([{ field: 'email', operator: '__null', value: 'false' }]),
    ).toEqual([{ field: 'email', operator: 'null', value: 'false' }]);
  });
});

describe('fromViewWireFilters', () => {
  it('restores __ prefixes and joins arrays back to CSV', () => {
    expect(
      fromViewWireFilters([
        { field: 'stock', operator: 'between', value: [1, 10] },
        { field: 'Name', operator: 'like', value: '%a%' },
      ]),
    ).toEqual([
      { field: 'stock', operator: '__between', value: '1,10' },
      { field: 'Name', operator: '__like', value: '%a%' },
    ]);
  });
});

describe('clauseToListFilterEntry', () => {
  it('uses a bare key for eq and a __op key otherwise', () => {
    expect(
      clauseToListFilterEntry({ field: 'status', operator: 'eq', value: 'activo' }),
    ).toEqual({ key: 'status', value: 'activo' });
    expect(
      clauseToListFilterEntry({ field: 'Name', operator: 'like', value: '%a%' }),
    ).toEqual({ key: 'Name__like', value: '%a%' });
    expect(
      clauseToListFilterEntry({
        field: 'stock',
        operator: 'between',
        value: ['1', '10'],
      }),
    ).toEqual({ key: 'stock__between', value: '1,10' });
  });
});
