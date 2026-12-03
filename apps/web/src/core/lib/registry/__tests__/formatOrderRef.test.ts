// ---------------------------------------------------------------------------
// formatOrderRef.test.ts — unit coverage for the future-proof orderRef
// formatter.
//
// Pedidos now carry a human-readable `orderNumber` (e.g. `ORD-2026-042`)
// returned by the backend. The helper centralises the rendering rule so a
// later change (e.g. prefix stripping, locale digits) lands in one place.
//
// Today the helper is a passthrough: every value flows out unchanged so the
// UI keeps the exact reference the operator scanned. Edge cases (empty
// string, non-string inputs) collapse to a safe fallback so a malformed
// payload never crashes the list/detail surface.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { formatOrderRef } from '../sqlOrderHelpers';

describe('formatOrderRef', () => {
  it('returns a well-formed orderNumber unchanged (passthrough)', () => {
    expect(formatOrderRef('ORD-2026-042')).toBe('ORD-2026-042');
  });

  it('preserves the value verbatim when the prefix / year differ', () => {
    expect(formatOrderRef('PED-1999-001')).toBe('PED-1999-001');
    expect(formatOrderRef('INV-2030-9')).toBe('INV-2030-9');
  });

  it('trims surrounding whitespace but keeps the inner content', () => {
    expect(formatOrderRef('  ORD-2026-042  ')).toBe('ORD-2026-042');
  });

  it('falls back to an empty string when the input is empty or whitespace', () => {
    expect(formatOrderRef('')).toBe('');
    expect(formatOrderRef('   ')).toBe('');
  });

  it('falls back to an empty string for non-string inputs', () => {
    expect(formatOrderRef(null)).toBe('');
    expect(formatOrderRef(undefined)).toBe('');
    expect(formatOrderRef(123)).toBe('');
  });
});
