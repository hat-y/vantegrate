// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import FieldRenderer from '@/core/components/entity/FieldRenderer';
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

describe('FieldRenderer', () => {
  afterEach(() => cleanup());

  // --- View mode → FieldView ---

  it('renders FieldView when mode is view (REQ-GEN-005)', () => {
    const field = makeField({ kind: 'text' });
    renderWithQuery(<FieldRenderer field={field} value="Hello" mode="view" />);
    // FieldView renders the value directly
    expect(screen.getByText('Hello')).toBeDefined();
  });

  it('renders FieldView em-dash for null in view mode', () => {
    const field = makeField({ kind: 'text' });
    renderWithQuery(<FieldRenderer field={field} value={null} mode="view" />);
    expect(screen.getByText('—')).toBeDefined();
  });

  // --- Edit/create mode → FieldWidget ---

  it('renders FieldWidget when mode is edit', () => {
    const field = makeField({ kind: 'text' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="Hello"
        mode="edit"
        onChange={() => {}}
      />,
    );
    // FieldWidget renders an input
    const input = screen.getByRole('textbox');
    expect(input).toBeDefined();
    expect((input as HTMLInputElement).value).toBe('Hello');
  });

  it('renders FieldWidget when mode is create', () => {
    const field = makeField({ kind: 'text' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value=""
        mode="create"
        onChange={() => {}}
      />,
    );
    const input = screen.getByRole('textbox');
    expect(input).toBeDefined();
  });

  it('throws when edit/create mode is used without onChange', () => {
    const field = makeField({ kind: 'text' });
    expect(() => {
      renderWithQuery(<FieldRenderer field={field} value="" mode="edit" />);
    }).toThrow(/onChange/);
  });

  // --- Each kind dispatches correctly ---

  it('renders number input for kind=number in edit mode', () => {
    const field = makeField({ kind: 'number' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value={42}
        mode="edit"
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('spinbutton')).toBeDefined();
  });

  it('renders boolean select for kind=boolean in edit mode', () => {
    const field = makeField({ kind: 'boolean' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value={true}
        mode="edit"
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox')).toBeDefined();
  });

  it('renders picklist select for kind=picklist in edit mode', () => {
    const field = makeField({
      kind: 'picklist',
      config: { options: [{ value: 'a', label: 'A' }] },
    });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="a"
        mode="edit"
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox')).toBeDefined();
  });

  // --- Lookup → LookupField widget (slice 3 of feat/entity-form-prod-readiness) ---

  it('renders LookupField for lookup in view mode (FieldView shows the resolved label)', () => {
    const field = makeField({
      kind: 'lookup',
      apiName: 'customerId',
      config: {},
    });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="id-1"
        mode="view"
        lookupOptions={{
          customerId: [
            { value: 'id-1', label: 'Alice' },
            { value: 'id-2', label: 'Bob' },
          ],
        }}
      />,
    );
    // FieldView shows the resolved label for the matching id.
    expect(screen.getByText('Alice')).toBeDefined();
  });

  it('renders LookupField for lookup in edit mode with the supplied options', () => {
    const field = makeField({
      kind: 'lookup',
      apiName: 'customerId',
      config: {},
    });
    const onChange = vi.fn();
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="id-1"
        mode="edit"
        onChange={onChange}
        lookupOptions={{
          customerId: [
            { value: 'id-1', label: 'Alice' },
            { value: 'id-2', label: 'Bob' },
          ],
        }}
      />,
    );
    // The lookup widget renders the in-house ModelCombobox input.
    const input = screen.getByRole('combobox');
    expect(input).toBeDefined();
    // The input shows the resolved label when one matches.
    expect((input as HTMLInputElement).value).toBe('Alice');
  });

  it('renders LookupField for stale kind=text FK when lookupOptions are hydrated', () => {
    const field = makeField({
      kind: 'text',
      apiName: 'customerId',
      config: { maxLength: 60 },
    });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="id-1"
        mode="create"
        onChange={() => {}}
        lookupOptions={{
          customerId: [
            { value: 'id-1', label: 'Alice' },
            { value: 'id-2', label: 'Bob' },
          ],
        }}
      />,
    );
    const input = screen.getByRole('combobox');
    expect((input as HTMLInputElement).value).toBe('Alice');
  });

  it('renders LookupField with empty options when lookupOptions omits the field', () => {
    // Lookup target unresolvable from the field apiName (no Id suffix, no
    // config.targetObjectKey) => the widget renders its developer-warning
    // badge. The renderer must still accept the prop without crashing.
    const field = makeField({
      kind: 'lookup',
      apiName: 'owner',
      config: {},
    });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value=""
        mode="edit"
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId('unsupported-field')).toBeDefined();
  });

  // --- assertNever exhaustiveness (REQ-GEN-008a) ---
  // The compile-time check is exercised by tsc --noEmit.
  // At runtime, an unexpected kind at edit/create throws.

  it('throws at runtime when edit mode receives a kind outside the closed union', () => {
    // Simulate an unsupported kind at runtime (cast needed because TS prevents
    // it at compile time, which is exactly what REQ-GEN-008a mandates).
    const field = {
      ...makeField({ kind: 'text' }),
      kind: 'unsupported',
    } as unknown as FieldDefinition;

    expect(() => {
      renderWithQuery(
        <FieldRenderer
          field={field}
          value="x"
          mode="edit"
          onChange={() => {}}
        />,
      );
    }).toThrow(/unexpected field kind/);
  });

  it('renders view for unsupported kind in view mode (degrade gracefully)', () => {
    const field = {
      ...makeField({ kind: 'text' }),
      kind: 'unsupported',
    } as unknown as FieldDefinition;

    renderWithQuery(
      <FieldRenderer
        field={field}
        value="x"
        mode="view"
      />,
    );
    // In view mode, FieldView receives the field and renders fallback
    expect(screen.getByTestId('unsupported-field')).toBeDefined();
  });

  // --- image / link dispatch ---

  it('renders image link for kind=image in view mode', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="https://example.com/x.png"
        mode="view"
      />,
    );
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://example.com/x.png');
  });

  it('renders URL input for kind=image in edit mode', () => {
    const field = makeField({ kind: 'image', apiName: 'photoUrl' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="https://example.com/x.png"
        mode="edit"
        onChange={() => {}}
      />,
    );
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.type).toBe('url');
    expect(input.value).toBe('https://example.com/x.png');
  });

  it('renders anchor for kind=link in view mode', () => {
    const field = makeField({ kind: 'link', apiName: 'website' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="https://example.com/page"
        mode="view"
      />,
    );
    const anchor = document.querySelector('a');
    expect(anchor).toBeTruthy();
  });

  it('renders URL input for kind=link in edit mode', () => {
    const field = makeField({ kind: 'link', apiName: 'website' });
    renderWithQuery(
      <FieldRenderer
        field={field}
        value="https://example.com/page"
        mode="edit"
        onChange={() => {}}
      />,
    );
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.type).toBe('url');
    expect(input.value).toBe('https://example.com/page');
  });
});
