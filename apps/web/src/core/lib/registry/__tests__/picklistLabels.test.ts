// @vitest-environment node
// ---------------------------------------------------------------------------
// picklistLabels.test.ts — OBJ-POLISH-ARCH-004.
//
// Covers the three exports from `picklistLabels.ts`:
//   - humanizePicklistValue     (raw string → display)
//   - picklistOptionsFromField  (coerce config.options into {value,label}[])
//   - labelForPicklistValue     (lookup + fallback humanize)
//
// Both the function and the consumers operate on the union shape
// `string[] | {value,label}[]`; both branches must stay covered.
// ---------------------------------------------------------------------------

import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '@/custom/types/customObjects';
import {
  humanizePicklistValue,
  labelForPicklistValue,
  picklistOptionsFromField,
} from '../picklistLabels';

function makeField(
  config: Record<string, unknown> = {},
): Pick<FieldDefinition, 'config'> {
  return { config: config as FieldDefinition['config'] };
}

describe('humanizePicklistValue', () => {
  it('title-cases a lowercase raw value', () => {
    expect(humanizePicklistValue('enviado')).toBe('Enviado');
    expect(humanizePicklistValue('borrador')).toBe('Borrador');
  });

  it('keeps an already-capitalized value unchanged', () => {
    expect(humanizePicklistValue('Confirmado')).toBe('Confirmado');
  });

  it('trims leading/trailing whitespace before capitalizing', () => {
    expect(humanizePicklistValue('  enviado  ')).toBe('Enviado');
  });

  it('returns empty string when input is empty/whitespace-only', () => {
    expect(humanizePicklistValue('')).toBe('');
    expect(humanizePicklistValue('   ')).toBe('');
  });

  it('does NOT title-case the rest of the string (only first letter)', () => {
    expect(humanizePicklistValue('en preparacion')).toBe('En preparacion');
  });
});

describe('picklistOptionsFromField', () => {
  it('coerces a string[] config into {value,label} pairs', () => {
    const field = makeField({
      options: ['borrador', 'confirmado', 'enviado'],
    });
    expect(picklistOptionsFromField(field)).toEqual([
      { value: 'borrador', label: 'Borrador' },
      { value: 'confirmado', label: 'Confirmado' },
      { value: 'enviado', label: 'Enviado' },
    ]);
  });

  it('passes {value,label} entries through, keeping explicit labels', () => {
    const field = makeField({
      options: [
        { value: 'draft', label: 'Borrador (draft)' },
        { value: 'shipped', label: 'Enviado al cliente' },
      ],
    });
    expect(picklistOptionsFromField(field)).toEqual([
      { value: 'draft', label: 'Borrador (draft)' },
      { value: 'shipped', label: 'Enviado al cliente' },
    ]);
  });

  it('falls back to humanized value when {value,label}.label is missing/blank', () => {
    const field = makeField({
      options: [
        { value: 'low_stock', label: '' },
        { value: 'in_stock', label: '   ' },
      ],
    });
    expect(picklistOptionsFromField(field)).toEqual([
      { value: 'low_stock', label: 'Low_stock' },
      { value: 'in_stock', label: 'In_stock' },
    ]);
  });

  it('returns [] when config is missing', () => {
    expect(picklistOptionsFromField({ config: undefined })).toEqual([]);
    expect(picklistOptionsFromField({})).toEqual([]);
  });

  it('returns [] when config.options is missing', () => {
    const field = makeField({ maxLength: 80 } as Record<string, unknown>);
    expect(picklistOptionsFromField(field)).toEqual([]);
  });

  it('accepts a field with loose shape (`config: unknown`)', () => {
    // Defensive: callers may pass partially-typed field shapes from older
    // metadata. The function should not throw on a non-conforming `config`.
    const looseField = { config: { options: ['a', 'b'] } } as unknown as {
      config?: unknown;
    };
    expect(picklistOptionsFromField(looseField)).toEqual([
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ]);
  });
});

describe('labelForPicklistValue', () => {
  it('returns the matching option label', () => {
    const field = makeField({
      options: [
        { value: 'draft', label: 'Borrador' },
        { value: 'shipped', label: 'Enviado' },
      ],
    });
    expect(labelForPicklistValue(field, 'shipped')).toBe('Enviado');
  });

  it('falls back to humanized value when the option is unknown', () => {
    const field = makeField({
      options: [{ value: 'draft', label: 'Borrador' }],
    });
    expect(labelForPicklistValue(field, 'mystery_state')).toBe('Mystery_state');
  });

  it('returns "" for null/undefined/empty values (no fallback)', () => {
    const field = makeField({
      options: [{ value: 'draft', label: 'Borrador' }],
    });
    expect(labelForPicklistValue(field, null)).toBe('');
    expect(labelForPicklistValue(field, undefined)).toBe('');
    expect(labelForPicklistValue(field, '')).toBe('');
  });

  it('stringifies non-string values before lookup', () => {
    const field = makeField({
      options: [{ value: '1', label: 'Uno' }],
    });
    expect(labelForPicklistValue(field, 1)).toBe('Uno');
  });

  it('humanizes the raw value when the field has no options at all', () => {
    const field = makeField({});
    expect(labelForPicklistValue(field, 'cancelled')).toBe('Cancelled');
  });
});
