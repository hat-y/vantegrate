// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useExcludedFields.test.ts — declarative exclusion list per objectKey.
//
// The hook lets the generic EntityForm / EntityDetailContent skip per-object
// fields without inlining `isSqlOrderApiName(objectKey)` branching. Today
// only Pedido opts out of `productId` / `qty` (the line-items editor owns
// those — see PR5a / OBJ-POLISH-FE-010 / OBJ-POLISH-FE-011).
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useExcludedFields } from '../useExcludedFields';

describe('useExcludedFields', () => {
  it('returns {productId, qty} for an Order objectKey', () => {
    const { result } = renderHook(() => useExcludedFields('Order'));
    expect(result.current).toEqual(new Set(['productId', 'qty']));
  });

  it('matches Order__c variants', () => {
    const { result } = renderHook(() => useExcludedFields('Order__c'));
    expect(result.current).toEqual(new Set(['productId', 'qty']));
  });

  it('returns an empty set for non-Order objects', () => {
    const { result } = renderHook(() => useExcludedFields('Customer'));
    expect(result.current).toEqual(new Set());
  });

  it('returns an empty set for an unknown objectKey', () => {
    const { result } = renderHook(() => useExcludedFields('Invoice'));
    expect(result.current).toEqual(new Set());
  });

  it('exposes has() lookups for the consumer (no per-token branching required)', () => {
    // Triangulate: the returned set is the ONLY surface where 'productId'
    // or 'qty' should appear. A consumer can build `set.has(apiName)`
    // safely — no regex or branch on objectKey required.
    const { result } = renderHook(() => useExcludedFields('Order'));
    expect(result.current.has('productId')).toBe(true);
    expect(result.current.has('qty')).toBe(true);
    expect(result.current.has('customerId')).toBe(false);
  });
});
