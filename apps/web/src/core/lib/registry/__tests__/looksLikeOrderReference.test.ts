// ---------------------------------------------------------------------------
// looksLikeOrderReference.test.ts — unit coverage for the value-shape heuristic
// that drives the EntityList primary-column styling decision.
//
// The helper is intentionally value-shaped (not per-object) so the entity
// boundary keeps passing REQ-GEN-009. These tests pin both the positive
// cases the operator sees in production and the negative cases that would
// otherwise over-style real company / product names.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { looksLikeOrderReference } from '../looksLikeOrderReference';

describe('looksLikeOrderReference', () => {
  // (a) Positive cases — values that must trigger the mono / text-xs style.

  it('matches a Pedido reference', () => {
    expect(looksLikeOrderReference('ORD-2026-042')).toBe(true);
  });

  it('matches shorter reference forms (year + 1-digit serial)', () => {
    expect(looksLikeOrderReference('PED-1999-001')).toBe(true);
    expect(looksLikeOrderReference('INV-2030-9')).toBe(true);
  });

  it('matches case-insensitively', () => {
    expect(looksLikeOrderReference('cust-001')).toBe(true);
    expect(looksLikeOrderReference('OrD-2026-042')).toBe(true);
  });

  it('matches underscore-separated references too', () => {
    expect(looksLikeOrderReference('REF_2026_042')).toBe(true);
  });

  it('matches a single separator segment', () => {
    expect(looksLikeOrderReference('R-1')).toBe(true);
  });

  // (b) Negative cases — values that must NOT trigger the mono style.

  it('rejects names with whitespace', () => {
    expect(looksLikeOrderReference('ACME Corp')).toBe(false);
    expect(looksLikeOrderReference('Pedido aaaaaaaa')).toBe(false);
  });

  it('rejects names with no separator', () => {
    expect(looksLikeOrderReference('Widget')).toBe(false);
    expect(looksLikeOrderReference('ACME')).toBe(false);
  });

  it('rejects empty and whitespace-only inputs', () => {
    expect(looksLikeOrderReference('')).toBe(false);
    expect(looksLikeOrderReference('   ')).toBe(false);
  });

  it('rejects values that exceed the reference length cap', () => {
    const long = `ORD-${'x'.repeat(80)}`;
    expect(looksLikeOrderReference(long)).toBe(false);
  });

  it('rejects names that start with a digit (no leading letter segment)', () => {
    expect(looksLikeOrderReference('2026-ORD-042')).toBe(false);
  });
});
