// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// FieldWidget.placeholder.test.tsx — OBJ-POLISH-UX-001.
//
// FieldWidget should forward `field.config.placeholder` to its text, number,
// date and array sub-components so chrome-level forms can show field-specific
// hints (e.g. "Buscar por SKU…", "DD/MM/AAAA", "+ Agregá hasta 5 tags").
//
// The fix only touches text/number/date/array inputs. Boolean/picklist/lookup
// already render their own chrome (select / LookupField) where the placeholder
// contract does not apply.
// ---------------------------------------------------------------------------

import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import FieldWidget from '@/core/components/forms/FieldWidget';
import type { FieldDefinition } from '@/custom/types/customObjects';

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

describe('FieldWidget — field.config.placeholder forwarding (UX-001)', () => {
  afterEach(() => cleanup());

  it('text input renders placeholder from config.placeholder', () => {
    const field = makeField({
      kind: 'text',
      apiName: 'sku',
      config: { placeholder: 'Buscar por SKU…' },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.placeholder).toBe('Buscar por SKU…');
  });

  it('number input renders placeholder from config.placeholder', () => {
    const field = makeField({
      kind: 'number',
      apiName: 'stock',
      config: { placeholder: 'Cantidad en depósito' },
    });
    render(<FieldWidget field={field} value={undefined} onChange={() => {}} />);
    const input = screen.getByRole('spinbutton') as HTMLInputElement;
    expect(input.placeholder).toBe('Cantidad en depósito');
  });

  it('date input renders placeholder from config.placeholder', () => {
    const field = makeField({
      kind: 'date',
      apiName: 'deliveryDate',
      config: { placeholder: 'DD/MM/AAAA' },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = document.querySelector('input[type="date"]') as HTMLInputElement;
    expect(input.placeholder).toBe('DD/MM/AAAA');
  });

  it('datetime-local input renders placeholder from config.placeholder', () => {
    const field = makeField({
      kind: 'date',
      apiName: 'scheduledAt',
      config: { placeholder: 'DD/MM/AAAA HH:MM', format: 'datetime' },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = document.querySelector(
      'input[type="datetime-local"]',
    ) as HTMLInputElement;
    expect(input.placeholder).toBe('DD/MM/AAAA HH:MM');
  });

  it('array input items render placeholder from config.placeholder', () => {
    const field = makeField({
      kind: 'array',
      apiName: 'tags',
      config: { placeholder: 'Etiqueta…' },
    });
    // Seed with one item so the array renders at least one input row.
    render(<FieldWidget field={field} value={['alpha']} onChange={() => {}} />);
    const inputs = document.querySelectorAll(
      'div[data-field-apiname="tags"] input[type="text"]',
    );
    expect(inputs.length).toBeGreaterThan(0);
    expect((inputs[0] as HTMLInputElement).placeholder).toBe('Etiqueta…');
  });

  it('text input renders empty placeholder when config.placeholder is undefined', () => {
    const field = makeField({ kind: 'text', apiName: 'name' });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.placeholder).toBe('');
  });

  it('boolean select does NOT surface config.placeholder as its placeholder attribute', () => {
    // The boolean sub-component is a <select>; the placeholder contract does
    // not apply (its "no selection" affordance is the empty <option> with `—`).
    const field = makeField({
      kind: 'boolean',
      apiName: 'isActive',
      config: { placeholder: 'should-be-ignored' },
    });
    render(<FieldWidget field={field} value={false} onChange={() => {}} />);
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    // <select> elements have no `placeholder` attribute at all — assert the
    // ignored placeholder string never reached the DOM.
    expect(select.outerHTML).not.toContain('should-be-ignored');
  });

  it('picklist select does NOT surface config.placeholder as its placeholder attribute', () => {
    const field = makeField({
      kind: 'picklist',
      apiName: 'status',
      config: {
        placeholder: 'should-be-ignored',
        options: [{ value: 'borrador', label: 'Borrador' }],
      },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.outerHTML).not.toContain('should-be-ignored');
  });
});
