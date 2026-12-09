// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FieldDefinition } from '@/custom/types/customObjects';

const mockInlinePatch = vi.fn();

vi.mock('../InlineEdit.actions', () => ({
  inlinePatchRecordAction: (...args: unknown[]) => mockInlinePatch(...args),
}));

const { default: InlineEditableFieldRow } = await import(
  '../InlineEditableFieldRow'
);

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: overrides.apiName ?? 'Name',
    label: overrides.label ?? 'Nombre',
    kind: overrides.kind ?? 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: overrides.config ?? null,
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('InlineEditableFieldRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInlinePatch.mockResolvedValue({ kind: 'ok', nextValue: 'Nuevo' });
  });

  afterEach(() => {
    cleanup();
  });

  it('shows FieldView in view mode and enters editing on click', () => {
    const onSaved = vi.fn();
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={onSaved}
      />,
    );

    expect(screen.getByText('Acme')).toBeTruthy();
    expect(screen.getByTestId('inline-field-edit-affordance')).toBeTruthy();
    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
      'editing',
    );
    expect(screen.getByDisplayValue('Acme')).toBeTruthy();
  });

  it('does not enter editing when disabled', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
        disabled
      />,
    );

    fireEvent.click(screen.getByText('Acme'));
    expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
      'view',
    );
    expect(screen.queryByTestId('inline-field-edit-affordance')).toBeNull();
  });

  it('cancels on Escape without calling the action', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    const input = screen.getByDisplayValue('Acme');
    fireEvent.keyDown(input.closest('div')!, { key: 'Escape' });
    expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
      'view',
    );
    expect(mockInlinePatch).not.toHaveBeenCalled();
  });

  it('cancels via Cancelar without calling the action', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    fireEvent.click(screen.getByTestId('inline-field-cancel'));
    expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
      'view',
    );
    expect(mockInlinePatch).not.toHaveBeenCalled();
  });

  it('cancels on click outside without calling the action', () => {
    render(
      <div>
        <button type="button" data-testid="outside">
          Outside
        </button>
        <InlineEditableFieldRow
          field={makeField()}
          value="Acme"
          recordId="rec-1"
          apiName="Customer"
          onSaved={vi.fn()}
        />
      </div>,
    );

    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    fireEvent.pointerDown(screen.getByTestId('outside'));
    expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
      'view',
    );
    expect(mockInlinePatch).not.toHaveBeenCalled();
  });

  it('commits on Enter and calls onSaved', async () => {
    const onSaved = vi.fn();
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    const input = screen.getByDisplayValue('Acme');
    fireEvent.change(input, { target: { value: 'Nuevo' } });
    fireEvent.keyDown(input.closest('div')!, { key: 'Enter' });

    await waitFor(() => {
      expect(mockInlinePatch).toHaveBeenCalled();
      expect(onSaved).toHaveBeenCalledWith('Nuevo');
    });
  });

  it('surfaces error state when the action fails', async () => {
    mockInlinePatch.mockResolvedValue({
      kind: 'error',
      code: 'FORBIDDEN',
      message: 'No tenés permisos para realizar esta acción.',
    });

    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    fireEvent.keyDown(screen.getByDisplayValue('Acme').closest('div')!, {
      key: 'Enter',
    });

    await waitFor(() => {
      expect(screen.getByTestId('inline-field-error')).toBeTruthy();
      expect(screen.getByTestId('inline-field-Name').getAttribute('data-mode')).toBe(
        'error',
      );
    });
  });
});

// ---------------------------------------------------------------------------
// FE-006 — aria-live region announces "Guardado" / "Error al guardar".
// UX-002 — Pencil icon hover opacity bumped from 45 to 65.
// ---------------------------------------------------------------------------

describe('InlineEditableFieldRow — FE-006 aria-live + UX-002 pencil opacity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInlinePatch.mockResolvedValue({ kind: 'ok', nextValue: 'Nuevo' });
  });

  it('FE-006.a — row carries role="group" and aria-label', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );
    const row = screen.getByTestId('inline-field-Name');
    expect(row.getAttribute('role')).toBe('group');
    expect(row.getAttribute('aria-label')).toBeTruthy();
  });

  it('FE-006.b — row exposes an aria-live="polite" region', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );
    const live = screen.getAllByTestId('inline-field-aria-live')[0];
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.className).toContain('sr-only');
  });

  it('FE-006.c — after a successful save the live region announces "Guardado"', async () => {
    const onSaved = vi.fn();
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getAllByTestId('inline-field-Name-trigger')[0]);
    fireEvent.change(screen.getByDisplayValue('Acme'), {
      target: { value: 'Nuevo' },
    });
    fireEvent.keyDown(screen.getByDisplayValue('Nuevo').closest('div')!, {
      key: 'Enter',
    });
    await waitFor(() => {
      expect(screen.getAllByTestId('inline-field-aria-live')[0].textContent).toBe(
        'Guardado',
      );
    });
  });

  it('FE-006.d — after a failed save the live region announces "Error al guardar"', async () => {
    mockInlinePatch.mockResolvedValue({
      kind: 'error',
      code: 'FORBIDDEN',
      message: 'No tenés permisos.',
    });
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByTestId('inline-field-Name-trigger')[0]);
    fireEvent.keyDown(screen.getByDisplayValue('Acme').closest('div')!, {
      key: 'Enter',
    });
    await waitFor(() => {
      expect(screen.getAllByTestId('inline-field-aria-live')[0].textContent).toBe(
        'Error al guardar',
      );
    });
  });

  it('UX-002 — Pencil icon hover opacity bumped to 0.65', () => {
    render(
      <InlineEditableFieldRow
        field={makeField()}
        value="Acme"
        recordId="rec-1"
        apiName="Customer"
        onSaved={vi.fn()}
      />,
    );
    const pencils = screen.getAllByTestId('inline-field-edit-affordance');
    expect(pencils.length).toBeGreaterThan(0);
    const pencil = pencils[0];
    const cls = pencil.getAttribute('class') ?? '';
    expect(cls).toContain('opacity-65');
    expect(cls).not.toContain('opacity-45');
  });

  it('shows the new prop value after the record refreshes while editing', () => {
    cleanup(); // this describe block has no afterEach cleanup
    const props = { field: makeField(), recordId: 'rec-1', apiName: 'Customer', onSaved: vi.fn() };
    const { rerender } = render(<InlineEditableFieldRow {...props} value="Acme" />);
    fireEvent.click(screen.getByTestId('inline-field-Name-trigger'));
    fireEvent.change(screen.getByDisplayValue('Acme'), { target: { value: 'Draft' } });
    expect(screen.getByDisplayValue('Draft')).toBeTruthy();
    rerender(<InlineEditableFieldRow {...props} value="Globex" />);
    expect(screen.getByDisplayValue('Globex')).toBeTruthy();
    expect(screen.queryByDisplayValue('Draft')).toBeNull();
  });
});
