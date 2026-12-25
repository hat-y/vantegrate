// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { defaultValueFor } from '@/core/lib/registry/fieldDefaults';
import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'testField',
    label: 'Test Field',
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('defaultValueFor', () => {
  it('prefers field.defaultValue when set (non-null, non-empty-string)', () => {
    const field = makeField({ kind: 'text', defaultValue: 'Hola', required: false });
    expect(defaultValueFor(field)).toBe('Hola');
  });

  it('returns empty string for required text with no defaultValue', () => {
    const field = makeField({ kind: 'text', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBe('');
  });

  // Was 0, which was saved without anybody typing it (sellium-records L31).
  it('leaves a required number with no defaultValue empty, so it is asked', () => {
    const field = makeField({ kind: 'number', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns false for required boolean with no defaultValue', () => {
    const field = makeField({ kind: 'boolean', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBe(false);
  });

  it('returns null for required date with no defaultValue', () => {
    const field = makeField({ kind: 'date', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns null for required picklist with no defaultValue', () => {
    const field = makeField({ kind: 'picklist', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns null for required lookup with no defaultValue', () => {
    const field = makeField({ kind: 'lookup', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns an empty array for required array with no defaultValue', () => {
    const field = makeField({ kind: 'array', required: true, defaultValue: null });
    expect(defaultValueFor(field)).toEqual([]);
  });

  it('returns null for non-required fields with no defaultValue', () => {
    const field = makeField({ kind: 'text', required: false, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns null for non-required number with no defaultValue', () => {
    const field = makeField({ kind: 'number', required: false, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('returns null for non-required boolean with no defaultValue', () => {
    const field = makeField({ kind: 'boolean', required: false, defaultValue: null });
    expect(defaultValueFor(field)).toBeNull();
  });

  it('treats empty string defaultValue as not-set and falls back', () => {
    const field = makeField({ kind: 'text', required: true, defaultValue: '' });
    expect(defaultValueFor(field)).toBe('');
  });

  it('treats numeric 0 defaultValue as a real value', () => {
    const field = makeField({ kind: 'number', required: false, defaultValue: 0 });
    expect(defaultValueFor(field)).toBe(0);
  });

  it('treats boolean false defaultValue as a real value', () => {
    const field = makeField({ kind: 'boolean', required: false, defaultValue: false });
    expect(defaultValueFor(field)).toBe(false);
  });
});
