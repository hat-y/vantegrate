import { describe, expect, it } from 'vitest';
import { deriveLookupLabel } from '../lookupOptions';

describe('deriveLookupLabel', () => {
  it('prefers Name over sku', () => {
    expect(
      deriveLookupLabel({ sku: 'SKU-1', Name: 'Remera' }, 'id-1'),
    ).toBe('Remera');
  });

  it('falls back to sku then id', () => {
    expect(deriveLookupLabel({ sku: 'SKU-1' }, 'id-1')).toBe('SKU-1');
    expect(deriveLookupLabel({}, 'id-1')).toBe('id-1');
  });
});
