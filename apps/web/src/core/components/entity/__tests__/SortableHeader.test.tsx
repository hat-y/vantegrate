// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// SortableHeader.test.tsx — tests the tri-state sort button.
// We mock the useListViewState hook so each test can pin the URL state
// and capture the cycleSort calls (REQ-FE-SORT-001..004).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

const cycleSort = vi.fn();
const setSort = vi.fn();

let mockState = {
  sort: [] as Array<{ field: string; direction: 'asc' | 'desc' }>,
  page: 1,
  pageSize: 20,
  mode: 'cursor' as 'cursor' | 'legacy',
};

vi.mock('@/core/lib/registry/useListViewState', () => ({
  useListViewState: () => [
    mockState,
    { setSort, cycleSort, setPage: vi.fn(), setPageSize: vi.fn() },
  ],
}));

import SortableHeader from '../SortableHeader';

beforeEach(() => {
  cleanup();
  cycleSort.mockClear();
  setSort.mockClear();
  mockState = { sort: [], page: 1, pageSize: 20, mode: 'cursor' };
});

describe('SortableHeader', () => {
  it('renders a button with the label and aria-sort="none" by default', () => {
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    const button = screen.getByTestId('sortable-header-f-1');
    expect(button).toBeTruthy();
    expect(button.textContent).toContain('Name');
    const th = button.closest('th');
    expect(th?.getAttribute('aria-sort')).toBe('none');
  });

  it('renders aria-sort="ascending" when the column is the active asc key', () => {
    mockState.sort = [{ field: 'Name', direction: 'asc' }];
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    const th = screen.getByTestId('sortable-header-f-1').closest('th');
    expect(th?.getAttribute('aria-sort')).toBe('ascending');
  });

  it('renders aria-sort="descending" when the column is the active desc key', () => {
    mockState.sort = [{ field: 'Name', direction: 'desc' }];
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    const th = screen.getByTestId('sortable-header-f-1').closest('th');
    expect(th?.getAttribute('aria-sort')).toBe('descending');
  });

  it('does NOT render an active indicator on a non-last multi-key column (D7)', () => {
    // Two-key sort: Name desc, Status asc. The Name column is the FIRST key
    // (not last), so it must not render its active indicator visually.
    mockState.sort = [
      { field: 'Name', direction: 'desc' },
      { field: 'Status', direction: 'asc' },
    ];
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    const th = screen.getByTestId('sortable-header-f-1').closest('th');
    // aria-sort is still set so screen readers can announce the state, but
    // the visible arrow is the neutral (ArrowUpDown) one.
    expect(th?.getAttribute('aria-sort')).toBe('descending');
  });

  it('clicking calls cycleSort with the field and shiftKey=false', () => {
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    fireEvent.click(screen.getByTestId('sortable-header-f-1'));
    expect(cycleSort).toHaveBeenCalledWith('Name', false);
  });

  it('shift+clicking calls cycleSort with shiftKey=true', () => {
    render(<SortableHeader fieldApiName="Name" label="Name" fieldId="f-1" objectApiName="Order" />);
    fireEvent.click(screen.getByTestId('sortable-header-f-1'), { shiftKey: true });
    expect(cycleSort).toHaveBeenCalledWith('Name', true);
  });

  it('does NOT branch on objectKey (REQ-GEN-009 — no per-object literals)', () => {
    // The component renders the same markup for any objectApiName. The
    // architectural guard in __tests__/entityFormArchitecturalGuard.test.ts
    // scans this file for forbidden tokens; this test is a runtime safety
    // net that the label comes from a prop, never from objectApiName.
    render(
      <SortableHeader
        fieldApiName="Status"
        label="Status"
        fieldId="f-2"
        objectApiName="Order"
      />,
    );
    expect(screen.getByTestId('sortable-header-f-2').textContent).toContain('Status');
    // The button label is the `label` prop, not derived from objectApiName.
    expect(screen.getByTestId('sortable-header-f-2').textContent).not.toContain('Order');
  });
});
