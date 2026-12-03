// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// ColumnPicker.test.tsx — exercises the column-picker popover (PR3b WU-5).
//
// REQ-FE-COL-001 (icon + click opens popover; Escape + outside-click close).
// REQ-FE-COL-002 (all fields sorted by displayOrder; Name disabled + checked).
// REQ-FE-COL-003 (toggle updates the parent via onToggle).
// REQ-FE-COL-004 (live count vs max; `atMax` disables remaining).
// REQ-FE-COL-005 (Name always selected).
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import ColumnPicker from '../ColumnPicker';
import type { FieldDefinition } from '@/custom/types/customObjects';

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  const apiName = overrides.apiName ?? 'Amount';
  return {
    id: overrides.id ?? `f-${apiName}`,
    objectId: overrides.objectId ?? 'obj-1',
    apiName,
    label: overrides.label ?? apiName,
    kind: overrides.kind ?? 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: overrides.config ?? null,
    isIndexed: false,
    isActive: true,
    displayOrder: overrides.displayOrder ?? 1,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function renderPicker(props: Partial<React.ComponentProps<typeof ColumnPicker>> = {}) {
  const onToggle = vi.fn();
  const onClose = vi.fn();
  const fields = props.fields ?? [
    makeField({ apiName: 'Name', label: 'Name', displayOrder: 0 }),
    makeField({ apiName: 'Status', displayOrder: 1 }),
    makeField({ apiName: 'Amount', displayOrder: 2 }),
  ];
  // ColumnPicker anchors to a trigger ref to compute its `position: fixed`
  // coordinates. In tests we provide a button ref so the panel can find its
  // bounding rect (jsdom returns an empty rect, so the panel renders at 0,0).
  const triggerRef = { current: document.createElement('button') };
  const utils = render(
    <ColumnPicker
      fields={fields}
      selectedColumns={props.selectedColumns ?? ['Name']}
      onToggle={onToggle}
      maxColumns={props.maxColumns ?? 50}
      onClose={onClose}
      triggerRef={triggerRef}
    />,
  );
  return { onToggle, onClose, ...utils };
}

describe('ColumnPicker', () => {
  beforeEach(() => {
    cleanup();
  });

  it('renders a dialog with role=dialog and aria-label', () => {
    renderPicker();
    const dialog = screen.getByRole('dialog', { name: /Columnas visibles/i });
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('data-testid')).toBe('column-picker');
  });

  it('renders fields sorted by displayOrder', () => {
    renderPicker({
      fields: [
        makeField({ apiName: 'Amount', displayOrder: 5 }),
        makeField({ apiName: 'Name', displayOrder: 0 }),
        makeField({ apiName: 'Status', displayOrder: 2 }),
      ],
    });
    const checkboxes = screen.getAllByRole('checkbox');
    const order = checkboxes.map((cb) => cb.getAttribute('data-testid'));
    expect(order).toEqual([
      'column-toggle-Name',
      'column-toggle-Status',
      'column-toggle-Amount',
    ]);
  });

  it('Name is always checked and disabled (REQ-FE-COL-005)', () => {
    renderPicker({ selectedColumns: ['Status'] }); // Note: Name not in selected
    const nameCb = screen.getByTestId('column-toggle-Name');
    expect((nameCb as HTMLInputElement).checked).toBe(true);
    expect((nameCb as HTMLInputElement).disabled).toBe(true);
  });

  it('renders the count vs max indicator (REQ-FE-COL-004)', () => {
    renderPicker({ selectedColumns: ['Name', 'Status'] });
    const dialog = screen.getByTestId('column-picker');
    expect(dialog.textContent).toContain('2 de 50 seleccionadas');
  });

  it('calls onToggle when a non-disabled checkbox is clicked', () => {
    const { onToggle } = renderPicker({ selectedColumns: ['Name'] });
    const cb = screen.getByTestId('column-toggle-Status');
    fireEvent.click(cb);
    expect(onToggle).toHaveBeenCalledWith('Status');
  });

  it('does NOT call onToggle when Name is clicked (disabled)', () => {
    const { onToggle } = renderPicker({ selectedColumns: ['Name'] });
    const cb = screen.getByTestId('column-toggle-Name');
    fireEvent.click(cb);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('disables remaining unselected checkboxes when atMax is reached', () => {
    const fields = [
      makeField({ apiName: 'Name', displayOrder: 0 }),
      makeField({ apiName: 'Status', displayOrder: 1 }),
      makeField({ apiName: 'Amount', displayOrder: 2 }),
    ];
    renderPicker({ fields, selectedColumns: ['Name', 'Status'], maxColumns: 2 });
    const amount = screen.getByTestId('column-toggle-Amount');
    expect((amount as HTMLInputElement).disabled).toBe(true);
    expect(amount.getAttribute('aria-disabled')).toBe('true');
  });

  it('calls onClose when Escape is pressed (REQ-FE-COL-001)', () => {
    const { onClose } = renderPicker();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('calls onClose on an outside mousedown', () => {
    const { onClose } = renderPicker();
    // Click somewhere outside the popover.
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    fireEvent.mouseDown(outside);
    expect(onClose).toHaveBeenCalled();
    document.body.removeChild(outside);
  });

  it('does NOT close on a mousedown INSIDE the popover', () => {
    const { onClose } = renderPicker();
    const dialog = screen.getByTestId('column-picker');
    fireEvent.mouseDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });
});
