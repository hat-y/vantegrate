// @vitest-environment node
// ---------------------------------------------------------------------------
// recordDisplayLabel.test.ts — unit coverage for the post-create success
// banner helper.
//
// Slice 4 of feat/entity-form-prod-readiness. The helper picks a human
// label for a RecordEnvelope by walking a priority list of label keys
// (case-insensitive) and falling back to the record id when none match.
// ---------------------------------------------------------------------------

import { describe, it, expect } from 'vitest';
import { recordDisplayLabel } from '../recordDisplayLabel';
import type { RecordEnvelope } from '@/custom/types/customObjects';

function makeRecord(
  data: Record<string, unknown>,
  id = 'rec-fallback',
): RecordEnvelope {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

describe('recordDisplayLabel', () => {
  // (a) Priority list — Name wins over Label, Label wins over Title, etc.

  it('prefers Name when present and non-empty', () => {
    expect(
      recordDisplayLabel(
        makeRecord({ Name: 'Alice', Label: 'fallback-label', Title: 'fallback-title' }),
      ),
    ).toBe('Alice');
  });

  // (b) Falls back to Label when Name is missing or empty.

  it('falls back to Label when Name is missing', () => {
    expect(recordDisplayLabel(makeRecord({ Label: 'L-1' }))).toBe('L-1');
  });

  it('falls back to Label when Name is an empty string', () => {
    expect(recordDisplayLabel(makeRecord({ Name: '', Label: 'L-1' }))).toBe('L-1');
  });

  // (c) Title / displayName are honored when Name and Label are missing.

  it('uses Title when Name and Label are missing', () => {
    expect(recordDisplayLabel(makeRecord({ Title: 'T-1' }))).toBe('T-1');
  });

  it('uses displayName case-insensitively', () => {
    expect(recordDisplayLabel(makeRecord({ displayname: 'D-1' }))).toBe('D-1');
  });

  // (d) Spanish keys (nombre / titulo) are honored in their priority slot.

  it('uses nombre (Spanish) before id fallback', () => {
    expect(recordDisplayLabel(makeRecord({ nombre: 'ACME' }))).toBe('ACME');
  });

  it('uses titulo (Spanish) before id fallback', () => {
    expect(recordDisplayLabel(makeRecord({ titulo: 'Resumen' }))).toBe('Resumen');
  });

  // (e) Id fallback — the banner must never be empty when a record is given.

  it('falls back to the record id when no label keys match', () => {
    expect(recordDisplayLabel(makeRecord({ foo: 'bar' }, 'rec-42'))).toBe('rec-42');
  });

  // (f) Pedido legible: the readable `orderNumber` is what the UI renders
  //     everywhere a record label is needed (list, detail header, breadcrumb).
  //     When both `Name` and `orderNumber` are present, `Name` still wins
  //     (existing priority order is unchanged), so the assertion only covers
  //     the realistic case where the backend sets `Name = orderNumber`.

  it('returns the orderNumber when Name is bound to the readable reference', () => {
    expect(
      recordDisplayLabel(
        makeRecord({
          Name: 'ORD-2026-042',
          orderNumber: 'ORD-2026-042',
          customerId: 'cust-1',
        }),
      ),
    ).toBe('ORD-2026-042');
  });

  it('still prefers orderNumber when Name is missing (defensive case)', () => {
    // Today every Pedido envelope carries both `Name` and `orderNumber`,
    // but if a future schema ever drops `Name` we still want the readable
    // reference to surface — recordDisplayLabel should fall through the
    // label-key priority list until it finds a non-empty value.
    expect(
      recordDisplayLabel(
        makeRecord({
          orderNumber: 'ORD-2026-007',
        }),
      ),
    ).toBe('ORD-2026-007');
  });
});