// @vitest-environment jsdom
//
// LookupField.test.tsx — unit tests for the LookupField widget.
//
// Slice 3 of feat/entity-form-prod-readiness. The widget renders the
// in-house ModelCombobox for `kind: 'lookup'` fields, with the option list
// pre-hydrated server-side. The behaviour we pin here:
//
//   - The server-side options reach the underlying combobox.
//   - Picking an option emits the corresponding id (value), not the label.
//   - Empty options: still renders an input; no exception.
//   - Field whose target cannot be resolved => developer warning badge.
//   - Error prop renders as an alert with the supplied message.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import LookupField from '@/core/components/forms/LookupField';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'customerId',
    label: 'Customer',
    kind: 'lookup',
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

const TWO_OPTIONS = [
  { value: 'rec-1', label: 'Alice' },
  { value: 'rec-2', label: 'Bob' },
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LookupField', () => {
  beforeEach(() => {
    resetLookupOptionsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ items: [] }),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetLookupOptionsCache();
  });

  // --- Server-side options reach the underlying combobox ---

  it('renders the supplied options in the dropdown after focus', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox');
    // The dropdown is rendered when the input is focused.
    fireEvent.focus(input);
    const list = screen.getByRole('listbox');
    expect(list).toBeDefined();
    expect(screen.getByRole('option', { name: /Alice/ })).toBeDefined();
    expect(screen.getByRole('option', { name: /Bob/ })).toBeDefined();
  });

  // --- Picking an option emits the id, not the label ---

  it('emits the matching id when the user picks an option', () => {
    const onChange = vi.fn();
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={onChange}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    const aliceOption = screen.getByRole('option', { name: /Alice/ });
    fireEvent.mouseDown(aliceOption);

    expect(onChange).toHaveBeenCalledWith('rec-1');
  });

  it('emits the id when the user picks a different option', () => {
    const onChange = vi.fn();
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value="rec-1"
        onChange={onChange}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox');
    // The input shows the current label (Alice) by default. The combobox
    // filters the dropdown by the query text, so we clear the query first
    // to see the full option list — this matches the real-world UX where
    // the user clears the input to see all options.
    fireEvent.change(input, { target: { value: '' } });
    const bobOption = screen.getByRole('option', { name: /Bob/ });
    fireEvent.mouseDown(bobOption);

    expect(onChange).toHaveBeenCalledWith('rec-2');
  });

  // --- Selected value highlights in the dropdown ---

  it('marks the option matching the current value as selected', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value="rec-2"
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox');
    // Clear the query so the combobox surfaces the full option list.
    fireEvent.change(input, { target: { value: '' } });
    const bobOption = screen.getByRole('option', { name: /Bob/ });
    // The combobox shows the selected option with a check mark; the
    // input text also reflects the picked label.
    expect(bobOption.textContent).toContain('✓');
  });

  // --- Empty options ---

  it('renders an empty input when no options are supplied (no exception)', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={() => {}}
        options={[]}
      />,
    );

    const input = screen.getByRole('combobox');
    expect(input).toBeDefined();
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('loads the lookup target when the parent modal passed no options', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          items: [
            { id: 'prod-1', data: { Name: 'Remera' } },
            { id: 'prod-2', data: { name: 'Buzo' } },
          ],
        }),
      }),
    );
    const field = makeField({
      apiName: 'productId',
      config: { targetObjectKey: 'Product' },
    });
    renderWithQuery(<LookupField field={field} value="" onChange={() => {}} />);

    const input = screen.getByRole('combobox');
    await waitFor(() => {
      fireEvent.focus(input);
      expect(screen.getByRole('option', { name: /Remera/ })).toBeDefined();
    });
    expect(screen.getByRole('option', { name: /Buzo/ })).toBeDefined();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/objects/Product/records'),
      expect.anything(),
    );
  });

  it('does not fetch when the parent already hydrated options', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  // --- Target unresolvable => developer warning ---

  it('renders a developer warning when the lookup target cannot be resolved', () => {
    // Field apiName has no `Id` suffix and no targetObjectKey config =>
    // resolveLookupTarget returns null. The widget must render the
    // UnsupportedFieldBadge with the dev-facing message.
    const field = makeField({
      apiName: 'owner',
      config: {},
    });

    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const badge = screen.getByTestId('unsupported-field');
    expect(badge).toBeDefined();
    expect(badge.textContent).toContain('Falta targetObjectKey');
  });

  // --- Config-based targetObjectKey takes precedence over the Id heuristic ---

  it('uses field.config.targetObjectKey when provided', () => {
    const onChange = vi.fn();
    const field = makeField({
      apiName: 'customerId', // heuristic would say 'Customer'
      config: { targetObjectKey: 'Account' },
    });

    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={onChange}
        options={[{ value: 'acc-1', label: 'Acme' }]}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    const acmeOption = screen.getByRole('option', { name: /Acme/ });
    fireEvent.mouseDown(acmeOption);

    expect(onChange).toHaveBeenCalledWith('acc-1');
  });

  // --- Error prop renders as an alert ---

  it('renders the error prop as an alert with the supplied message', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={() => {}}
        options={TWO_OPTIONS}
        error="Cliente requerido"
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeDefined();
    expect(alert.textContent).toBe('Cliente requerido');
  });

  // --- Lookup target is wired into the underlying control ---

  it('shows the matching label in the input when a value matches an option', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value="rec-1"
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('Alice');
  });

  it('never shows the raw id when no option matches', () => {
    const field = makeField();
    renderWithQuery(
      <LookupField
        field={field}
        value="rec-orphan"
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('No se pudo cargar el nombre');
  });

  // --- Suffix heuristic: customerId => Customer ---

  it('strips the trailing Id from the apiName to derive the target', () => {
    // No config.targetObjectKey, apiName ends with Id. The widget must
    // render the options that were hydrated by EntityScreen via the
    // shared resolveLookupTarget helper.
    const onChange = vi.fn();
    const field = makeField({
      apiName: 'customerId',
      config: {},
    });

    renderWithQuery(
      <LookupField
        field={field}
        value=""
        onChange={onChange}
        options={TWO_OPTIONS}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.mouseDown(screen.getByRole('option', { name: /Alice/ }));

    expect(onChange).toHaveBeenCalledWith('rec-1');
  });

  // --- Null / empty value === empty input ---

  it('renders an empty input when value is null', () => {
    const field = makeField();
    const { container } = renderWithQuery(
      <LookupField
        field={field}
        value={null}
        onChange={() => {}}
        options={TWO_OPTIONS}
      />,
    );

    const input = container.querySelector('input[role="combobox"]') as HTMLInputElement;
    expect(input).toBeDefined();
    expect(input.value).toBe('');
  });
});
