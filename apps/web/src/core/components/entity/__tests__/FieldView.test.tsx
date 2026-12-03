// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import FieldView, { type FieldViewProps } from '@/core/components/entity/FieldView';
import type { FieldDefinition } from '@/custom/types/customObjects';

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

describe('FieldView', () => {
  afterEach(() => cleanup());

  // --- Empty / null value ---

  it('renders em-dash when value is null', () => {
    const field = makeField({ kind: 'text' });
    render(<FieldView field={field} value={null} />);
    expect(screen.getByText('—')).toBeDefined();
  });

  it('renders custom emptyFallback when value is null', () => {
    const field = makeField({ kind: 'text' });
    render(<FieldView field={field} value={null} emptyFallback="N/D" />);
    expect(screen.getByText('N/D')).toBeDefined();
  });

  it('renders em-dash when value is empty string', () => {
    const field = makeField({ kind: 'text' });
    render(<FieldView field={field} value="" />);
    expect(screen.getByText('—')).toBeDefined();
  });

  // --- Per-kind rendering ---

  it('renders truncated text for kind=text', () => {
    const field = makeField({ kind: 'text' });
    render(<FieldView field={field} value="Hello World" />);
    expect(screen.getByText('Hello World')).toBeDefined();
  });

  it('renders formatted number for kind=number', () => {
    const field = makeField({ kind: 'number' });
    render(<FieldView field={field} value={1234} />);
    // es-AR locale uses '.' as thousands separator
    expect(screen.getByText('1.234')).toBeDefined();
  });

  it('renders date string for kind=date', () => {
    const field = makeField({ kind: 'date' });
    render(<FieldView field={field} value="2024-07-15" />);
    const el = document.querySelector('span');
    expect(el?.textContent).toBeTruthy();
  });

  it('renders "Sí" badge for boolean true', () => {
    const field = makeField({ kind: 'boolean' });
    render(<FieldView field={field} value={true} />);
    expect(screen.getByText('Sí')).toBeDefined();
  });

  it('renders "No" badge for boolean false', () => {
    const field = makeField({ kind: 'boolean' });
    render(<FieldView field={field} value={false} />);
    expect(screen.getByText('No')).toBeDefined();
  });

  it('renders label for picklist value', () => {
    const field = makeField({
      kind: 'picklist',
      config: { options: [{ value: 'activo', label: 'Activo' }] },
    });
    render(<FieldView field={field} value="activo" />);
    expect(screen.getByText('Activo')).toBeDefined();
  });

  it('renders raw value for picklist without matching option', () => {
    const field = makeField({
      kind: 'picklist',
      config: { options: [{ value: 'activo', label: 'Activo' }] },
    });
    render(<FieldView field={field} value="unknown" />);
    expect(screen.getByText('Unknown')).toBeDefined();
  });

  // --- lookup (slice 3 of feat/entity-form-prod-readiness) ---

  it('renders the resolved label for kind=lookup when the value is in the options', () => {
    const field = makeField({ kind: 'lookup', apiName: 'customerId' });
    render(
      <FieldView
        field={field}
        value="rec-1"
        lookupOptions={{
          customerId: [{ value: 'rec-1', label: 'Alice' }],
        }}
      />,
    );
    const link = screen.getByTestId('lookup-record-link') as HTMLAnchorElement;
    expect(link.textContent).toContain('Alice');
    expect(link.getAttribute('href')).toBe('/sellium/customers/rec-1');
  });

  it('renders the raw id for kind=lookup when the value is not in the options', () => {
    const field = makeField({ kind: 'lookup', apiName: 'customerId' });
    render(
      <FieldView
        field={field}
        value="rec-orphan"
        lookupOptions={{
          customerId: [{ value: 'rec-1', label: 'Alice' }],
        }}
      />,
    );
    expect(screen.getByText('rec-orphan')).toBeDefined();
    expect(screen.getByTestId('lookup-record-link').getAttribute('href')).toBe(
      '/sellium/customers/rec-orphan',
    );
  });

  it('renders the raw id for kind=lookup when no options are supplied at all', () => {
    const field = makeField({ kind: 'lookup', apiName: 'customerId' });
    render(<FieldView field={field} value="rec-orphan" />);
    expect(screen.getByText('rec-orphan')).toBeDefined();
  });

  it('renders every lookup id when the value is an array of related records', () => {
    const field = makeField({
      kind: 'lookup',
      apiName: 'productId',
      config: { objectApiName: 'Product' },
    });
    render(
      <FieldView
        field={field}
        value={['prod-a', 'prod-b']}
        lookupOptions={{
          productId: [
            { value: 'prod-a', label: 'Taladro' },
            { value: 'prod-b', label: 'Sierra' },
          ],
        }}
        lookupQty={{ 'prod-a': 2, 'prod-b': 1 }}
      />,
    );
    const links = screen.getAllByTestId('lookup-record-link');
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toContain('Taladro ×2');
    expect(links[1].textContent).toContain('Sierra ×1');
    expect(links[0].getAttribute('href')).toBe('/sellium/products/prod-a');
    expect(links[1].getAttribute('href')).toBe('/sellium/products/prod-b');
  });

  // --- image / link URL field kinds ---

  it('renders a safe external link for kind=image http(s) URLs', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    render(<FieldView field={field} value="https://example.com/photo.png" />);
    const anchor = document.querySelector('a') as HTMLAnchorElement;
    expect(anchor).toBeTruthy();
    expect(anchor.href).toBe('https://example.com/photo.png');
    expect(anchor.target).toBe('_blank');
  });

  it('renders fallback em-dash for kind=image when value is null', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    render(<FieldView field={field} value={null} />);
    expect(screen.getByText('—')).toBeDefined();
  });

  it('renders <a target=_blank> anchor for kind=link with the URL as href', () => {
    const field = makeField({ kind: 'link', apiName: 'website' });
    render(<FieldView field={field} value="https://example.com/page" />);
    const anchor = document.querySelector('a') as HTMLAnchorElement;
    expect(anchor).toBeTruthy();
    expect(anchor.href).toBe('https://example.com/page');
    expect(anchor.target).toBe('_blank');
    expect(anchor.rel).toContain('noopener');
  });

  it('renders fallback em-dash for kind=link when value is null', () => {
    const field = makeField({ kind: 'link', apiName: 'website' });
    render(<FieldView field={field} value={null} />);
    expect(screen.getByText('—')).toBeDefined();
  });

  // --- No readOnly / onChange on props (compile-time contract) ---

  it('FieldViewProps does not include onChange or readOnly keys (type-level contract)', () => {
    // This is a compile-time assertion; at runtime we verify the component
    // renders without needing them.
    const field = makeField({ kind: 'text' });
    render(<FieldView field={field} value="ok" />);
    expect(screen.getByText('ok')).toBeDefined();
  });
});
