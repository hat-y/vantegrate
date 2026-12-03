// ---------------------------------------------------------------------------
// entityExtensionKeys.test.ts — pinned typed closed-union for EntityExtension.
//
// Triangulates the registry-level contract: ORDER_KEY is the single literal
// 'Order' string used by the closed-union seam in EntityExtension.tsx.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { ORDER_KEY, type EntityExtensionObjectKey } from '../entityExtensionKeys';

describe('entityExtensionKeys', () => {
  it('pins ORDER_KEY to "Order"', () => {
    expect(ORDER_KEY).toBe('Order');
  });

  it('derives EntityExtensionObjectKey from ORDER_KEY', () => {
    // Type-level: a literal 'Order' string is assignable.
    const key: EntityExtensionObjectKey = 'Order';
    expect(key).toBe(ORDER_KEY);
  });
});
