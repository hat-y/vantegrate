// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import FieldWidget from '@/core/components/forms/FieldWidget';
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

describe('FieldWidget', () => {
  afterEach(() => cleanup());
  it('renders text input with maxLength from config', () => {
    const field = makeField({
      kind: 'text',
      apiName: 'Name',
      config: { maxLength: 80 },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = screen.getByRole('textbox');
    expect(input).toBeDefined();
    expect((input as HTMLInputElement).maxLength).toBe(80);
  });

  it('renders number input with min/max from config', () => {
    const field = makeField({
      kind: 'number',
      apiName: 'qty',
      config: { min: 0, max: 999999 },
    });
    render(<FieldWidget field={field} value={0} onChange={() => {}} />);
    const input = screen.getByRole('spinbutton');
    expect(input).toBeDefined();
    expect((input as HTMLInputElement).min).toBe('0');
    expect((input as HTMLInputElement).max).toBe('999999');
  });

  it('renders date input by default', () => {
    const field = makeField({ kind: 'date', apiName: 'created' });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = document.querySelector('input[type="date"]');
    expect(input).toBeDefined();
  });

  it('renders datetime-local when config.format is datetime', () => {
    const field = makeField({
      kind: 'date',
      apiName: 'scheduled',
      config: { format: 'datetime' },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = document.querySelector('input[type="datetime-local"]');
    expect(input).toBeDefined();
  });

  it('renders boolean select with Sí/No options', () => {
    const field = makeField({ kind: 'boolean', apiName: 'isActive' });
    render(<FieldWidget field={field} value={true} onChange={() => {}} />);
    const combobox = screen.getByRole('combobox');
    expect(combobox).toBeDefined();
    const options = (combobox as HTMLSelectElement).options;
    expect(options).toHaveLength(3); // empty + Sí + No
    expect(options[1].textContent).toBe('Sí');
    expect(options[2].textContent).toBe('No');
  });

  it('renders picklist select with options from config', () => {
    const field = makeField({
      kind: 'picklist',
      apiName: 'status',
      config: {
        options: [
          { value: 'activo', label: 'Activo' },
          { value: 'inactivo', label: 'Inactivo' },
        ],
      },
    });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const combobox = screen.getByRole('combobox');
    expect(combobox).toBeDefined();
    const options = (combobox as HTMLSelectElement).options;
    expect(options).toHaveLength(3);
    expect(options[1].textContent).toBe('Activo');
    expect(options[2].textContent).toBe('Inactivo');
  });

  it('does NOT handle lookup — that path is owned by LookupField', () => {
    // Lookup is no longer dispatched by FieldWidget. The default branch
    // (unknown kind) falls back to a text input, which is the safe
    // behaviour for a kind FieldWidget does not own. FieldRenderer is
    // expected to route lookup fields to LookupField instead.
    const field = makeField({ kind: 'lookup', apiName: 'relatedTo' });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    // The default branch renders a text input — the lookup placeholder
    // is gone and the lookup kind is no longer handled here.
    const input = screen.getByRole('textbox');
    expect(input).toBeDefined();
    expect(screen.queryByText('Selector de relación — próximamente')).toBeNull();
  });

  it('edits generic string array items (non-image apiName)', () => {
    const field = makeField({ kind: 'array', apiName: 'tags' });
    const onChange = vi.fn();
    render(
      <FieldWidget
        field={field}
        value={['alpha']}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('alpha'), {
      target: { value: 'beta' },
    });
    expect(onChange).toHaveBeenLastCalledWith(['beta']);

    fireEvent.click(screen.getByRole('button', { name: 'Agregar elemento' }));
    expect(onChange).toHaveBeenLastCalledWith(['beta', '']);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar elemento 2' }));
    expect(onChange).toHaveBeenLastCalledWith(['beta']);
  });

  it('manages imageKeys as a URL gallery (add / remove)', () => {
    const field = makeField({ kind: 'text', apiName: 'imageKeys' });
    const onChange = vi.fn();
    render(
      <FieldWidget
        field={field}
        value={'https://example.com/one.jpg'}
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId('image-list-imageKeys')).toBeTruthy();
    const urlInput = screen.getByPlaceholderText('https://… o /products/…');
    fireEvent.change(urlInput, {
      target: { value: 'https://example.com/two.jpg' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar URL' }));
    expect(onChange).toHaveBeenLastCalledWith(
      'https://example.com/one.jpg\nhttps://example.com/two.jpg',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Quitar imagen 1' }));
    expect(onChange).toHaveBeenLastCalledWith('https://example.com/two.jpg');
  });

  it('edits priceCents in major currency units without forcing decimals while typing', () => {
    const field = makeField({ kind: 'number', apiName: 'priceCents', label: 'Precio' });
    const onChange = vi.fn();
    render(<FieldWidget field={field} value={129950} onChange={onChange} />);
    const input = screen.getByDisplayValue('1.299,50') as HTMLInputElement;
    expect(input.type).toBe('text');
    fireEvent.change(input, { target: { value: '10' } });
    expect(onChange).toHaveBeenLastCalledWith(1000);
    expect(input.value).toBe('10');
    fireEvent.change(input, { target: { value: '10.' } });
    expect(input.value).toBe('10.');
    expect(onChange).toHaveBeenLastCalledWith(1000);
    fireEvent.change(input, { target: { value: '10.5' } });
    expect(onChange).toHaveBeenLastCalledWith(1050);
    expect(input.value).toBe('10.5');
  });

  it('accepts comma decimals for priceCents', () => {
    const field = makeField({ kind: 'number', apiName: 'priceCents', label: 'Precio' });
    const onChange = vi.fn();
    render(<FieldWidget field={field} value={undefined} onChange={onChange} />);
    // An empty amount shows nothing: a «0» in it read as a value.
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '10,50' } });
    expect(onChange).toHaveBeenLastCalledWith(1050);
    expect(input.value).toBe('10,50');
  });

  it('renders URL input for kind=image', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input).toBeDefined();
    expect(input.type).toBe('url');
  });

  it('edits URL text for kind=image', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    const onChange = vi.fn();
    render(<FieldWidget field={field} value="" onChange={onChange} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://example.com/x.png' } });
    expect(onChange).toHaveBeenLastCalledWith('https://example.com/x.png');
  });

  it('renders URL input for kind=link', () => {
    const field = makeField({ kind: 'link', apiName: 'website' });
    render(<FieldWidget field={field} value="" onChange={() => {}} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input).toBeDefined();
    expect(input.type).toBe('url');
  });

  it('renders error message when error prop is set', () => {
    const field = makeField({ kind: 'text', apiName: 'Name' });
    render(<FieldWidget field={field} value="" onChange={() => {}} error="Campo requerido" />);
    expect(screen.getByRole('alert')).toBeDefined();
    expect(screen.getByText('Campo requerido')).toBeDefined();
  });

  it('disables input when disabled prop is true', () => {
    const field = makeField({ kind: 'text', apiName: 'Name' });
    render(<FieldWidget field={field} value="" onChange={() => {}} disabled />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// FE-008 — propagate data-field-apiName to the field wrapper for scroll-to-error.
// ---------------------------------------------------------------------------

describe('FieldWidget data-field-apiName (FE-008)', () => {
  afterEach(() => cleanup());

  it('text input wrapper carries data-field-apiName', () => {
    const field = makeField({ kind: 'text', apiName: 'customerName' });
    const { container } = render(
      <FieldWidget field={field} value="" onChange={() => {}} />,
    );
    const node = container.querySelector('[data-field-apiname="customerName"]');
    expect(node).toBeTruthy();
  });

  it('number input wrapper carries data-field-apiName', () => {
    const field = makeField({ kind: 'number', apiName: 'qty' });
    const { container } = render(
      <FieldWidget field={field} value={0} onChange={() => {}} />,
    );
    const node = container.querySelector('[data-field-apiname="qty"]');
    expect(node).toBeTruthy();
  });

  it('picklist wrapper carries data-field-apiName', () => {
    const field = makeField({
      kind: 'picklist',
      apiName: 'status',
      config: { options: [{ value: 'borrador', label: 'Borrador' }] },
    });
    const { container } = render(
      <FieldWidget field={field} value="" onChange={() => {}} />,
    );
    const node = container.querySelector('[data-field-apiname="status"]');
    expect(node).toBeTruthy();
  });

  it('boolean wrapper carries data-field-apiName', () => {
    const field = makeField({ kind: 'boolean', apiName: 'isActive' });
    const { container } = render(
      <FieldWidget field={field} value={false} onChange={() => {}} />,
    );
    const node = container.querySelector('[data-field-apiname="isActive"]');
    expect(node).toBeTruthy();
  });

  it('date wrapper carries data-field-apiName', () => {
    const field = makeField({ kind: 'date', apiName: 'deliveryDate' });
    const { container } = render(
      <FieldWidget field={field} value="" onChange={() => {}} />,
    );
    const node = container.querySelector('[data-field-apiname="deliveryDate"]');
    expect(node).toBeTruthy();
  });

  it('imageKeys gallery follows a new value from the parent', () => {
    const field = makeField({ kind: 'text', apiName: 'imageKeys' });
    const { rerender } = render(
      <FieldWidget field={field} value={'https://example.com/one.jpg'} onChange={vi.fn()} />,
    );
    expect(screen.getAllByRole('button', { name: /Quitar imagen/ })).toHaveLength(1);
    rerender(
      <FieldWidget
        field={field}
        value={'https://example.com/a.jpg\nhttps://example.com/b.jpg'}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button', { name: /Quitar imagen/ })).toHaveLength(2);
  });
});
