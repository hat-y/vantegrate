// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// SortableHeader.multi-key.test.tsx — visual indicator contract for multi-key
// sort. Operate mode, generic listing surface.
//
// Bug context: previously SortableHeader only rendered the directional
// arrow on the LAST key of a multi-key sort chain. The aria-sort attribute
// still flipped on every active column (screen readers said "ascending")
// but the user saw neutral `ArrowUpDown` on all but the last — making
// multi-key sort look indistinguishable from "this column is not part of
// the sort at all". For a Salesforce-like generic listing, every active
// column must show its direction visually. The last key still gets the
// primary indicator visual; secondary keys get a muted "in-chain" badge
// so the operator can still see the full sort chain at a glance.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

let mockState = {
  sort: [] as Array<{ field: string; direction: 'asc' | 'desc' }>,
  page: 1,
  pageSize: 20,
  mode: 'cursor' as 'cursor' | 'legacy',
};
const cycleSort = vi.fn();
const setSort = vi.fn();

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

describe('SortableHeader — multi-key visual contract', () => {
  it('shows the active directional arrow when this column is the LAST key', () => {
    mockState.sort = [{ field: 'Name', direction: 'asc' }];
    const { container } = render(
      <table>
        <thead>
          <tr>
            <SortableHeader
              fieldApiName="Name"
              label="Nombre"
              fieldId="f-1"
              objectApiName="Order"
            />
          </tr>
        </thead>
      </table>,
    );
    const th = screen.getByTestId('sortable-header-f-1').closest('th');
    expect(th?.getAttribute('aria-sort')).toBe('ascending');
    // Indicator: the chain-last pill is visible (primary).
    expect(
      container.querySelector('[data-testid="sort-indicator-primary"]'),
    ).toBeTruthy();
  });

  it('shows an in-chain indicator on a non-last multi-key column (was hidden before)', () => {
    // Two-key sort: Name desc, Status asc. Name is NOT last but it IS active.
    // The user must see that Name is part of the chain (direction shown),
    // not get the neutral `ArrowUpDown` that previously made it look inactive.
    mockState.sort = [
      { field: 'Name', direction: 'desc' },
      { field: 'Status', direction: 'asc' },
    ];
    const { container } = render(
      <table>
        <thead>
          <tr>
            <SortableHeader
              fieldApiName="Name"
              label="Nombre"
              fieldId="f-1"
              objectApiName="Order"
            />
            <SortableHeader
              fieldApiName="Status"
              label="Estado"
              fieldId="f-2"
              objectApiName="Order"
            />
          </tr>
        </thead>
      </table>,
    );
    const thName = screen.getByTestId('sortable-header-f-1').closest('th');
    expect(thName?.getAttribute('aria-sort')).toBe('descending');
    // New contract: every active column exposes an indicator node. The
    // non-last key uses the muted "in-chain" pill (data-testid="sort-indicator-<id>").
    expect(
      container.querySelector(
        '[data-testid="sort-indicator-f-1"]',
      ),
    ).toBeTruthy();
    // Status is the LAST key — it exposes the primary indicator instead.
    expect(
      container.querySelector('[data-testid="sort-indicator-primary"]'),
    ).toBeTruthy();
  });

  it('does NOT show an indicator on a column that is not in the sort chain', () => {
    mockState.sort = [{ field: 'Name', direction: 'asc' }];
    const { container } = render(
      <table>
        <thead>
          <tr>
            <SortableHeader
              fieldApiName="Name"
              label="Nombre"
              fieldId="f-1"
              objectApiName="Order"
            />
            <SortableHeader
              fieldApiName="Status"
              label="Estado"
              fieldId="f-2"
              objectApiName="Order"
            />
          </tr>
        </thead>
      </table>,
    );
    // Status is not in the chain → no indicator node.
    expect(
      container.querySelector('[data-testid="sort-indicator-f-2"]'),
    ).toBeNull();
  });
});
