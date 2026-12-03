// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// SortableHeader.pending.test.tsx — visual feedback while the URL update from
// a sort click is in flight. Operate mode, generic listing surface.
//
// Bug context: previously, clicking a sort header dispatched the change but
// the user got no feedback until the next render after router.refresh(). The
// click looked unresponsive on slow networks because nothing changed in the
// DOM in between. The sort is often the user's fastest interaction with a
// listing surface, so silent clicks feel broken.
//
// New contract:
//   - When cycleSort triggers a router replacement, the button surfaces a
//     `data-pending="true"` attribute on the trigger element so a CSS hook
//     can show motion/loading affordances. The attribute clears as soon as
//     the URL update settles (next render). The aria-busy attribute is set
//     on the parent <th> for screen readers.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import React from 'react';

let mockState = {
  sort: [] as Array<{ field: string; direction: 'asc' | 'desc' }>,
  page: 1,
  pageSize: 20,
  mode: 'cursor' as 'cursor' | 'legacy',
};

// cycleSort schedules a microtask to reset the pending flag.
let pending = false;
const cycleSort = vi.fn(() => {
  pending = true;
  Promise.resolve().then(() => {
    pending = false;
  });
});
const setSort = vi.fn(() => {
  pending = true;
  Promise.resolve().then(() => {
    pending = false;
  });
});

vi.mock('@/core/lib/registry/useListViewState', () => ({
  useListViewState: () => [
    mockState,
    {
      setSort,
      cycleSort,
      setPage: vi.fn(),
      setPageSize: vi.fn(),
    },
  ],
}));

import SortableHeader from '../SortableHeader';

beforeEach(() => {
  cleanup();
  cycleSort.mockClear();
  setSort.mockClear();
  mockState = { sort: [], page: 1, pageSize: 20, mode: 'cursor' };
  pending = false;
});

describe('SortableHeader — pending visual contract', () => {
  it('marks the button as pending immediately after click (data-pending=true)', () => {
    render(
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
    const button = screen.getByTestId('sortable-header-f-1');
    expect(button.getAttribute('data-pending')).not.toBe('true');
    fireEvent.click(button);
    // Synchronously after click, the hook surfaced pending=true.
    expect(button.getAttribute('data-pending')).toBe('true');
    // Wrap any pending microtasks in act() so React flushes the
    // post-microtask state refresh.
    return act(async () => {
      await Promise.resolve();
    });
  });

  it('clears the pending flag after the URL update settles', async () => {
    render(
      <table>
        <tbody>
          <tr>
            <SortableHeader
              fieldApiName="Name"
              label="Nombre"
              fieldId="f-1"
              objectApiName="Order"
            />
          </tr>
        </tbody>
      </table>,
    );
    const button = screen.getByTestId('sortable-header-f-1');
    fireEvent.click(button);
    expect(button.getAttribute('data-pending')).toBe('true');
    await act(async () => {
      await Promise.resolve();
    });
    expect(button.getAttribute('data-pending')).not.toBe('true');
  });

  it('sets aria-busy on the parent <th> while pending', () => {
    render(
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
    expect(th?.getAttribute('aria-busy')).toBe('false');
    fireEvent.click(screen.getByTestId('sortable-header-f-1'));
    expect(th?.getAttribute('aria-busy')).toBe('true');
  });
});
