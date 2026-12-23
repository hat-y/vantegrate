// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityList.sort-error.test.tsx — visible feedback when sort cannot be
// honoured. Operate mode, generic listing surface.
//
// Bug context: previously, if the backend rejected a sort with
// `INVALID_SORT_KEY` and the legacy fallback also failed, EntityList threw
// the error so the error boundary caught it. The user saw a blank page or a
// generic alert. Worse: the URL kept `?sort=<rejected>` and the next refresh
// would repeat the same error — the user could not understand why clicking
// the column header "did nothing" while the table still showed unsorted
// (or default-sorted) rows.
//
// Contract:
//   - A rejected sort says only what a person needs, with no internal names.
//   - The order leaves the URL, so no header claims an order that was not
//     applied; the rest of the view (search) stays.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

// Mock the surface boundary first.
const toastMock = vi.fn();

const listRecords = vi.fn();
const listFields = vi.fn();
const listViewPreferences = vi.fn();
const resolveObjectLabelInfo = vi.fn();
const hydrateLookupFieldOptions = vi.fn();

vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
  hydrateLookupFieldOptions: (...args: unknown[]) =>
    hydrateLookupFieldOptions(...args),
  resolveObjectLabelInfo: (...args: unknown[]) => resolveObjectLabelInfo(...args),
  getRecord: vi.fn(),
}));

vi.mock('@/core/lib/viewPreferencesClient', () => ({
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
}));

vi.mock('@/core/lib/registry/objectLabels', () => ({
  resolveObjectLabelInfo: (...args: unknown[]) => resolveObjectLabelInfo(...args),
}));

vi.mock('@/core/types/customObjects', async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    // Backend says: this column is not a known sort key.
    isInvalidSortKey: () => true,
    // Not a cursor-unstable hint; we want to hit the legacy fallback AND
    // then have that fallback ALSO reject the same key.
    isCursorUnstableSort: () => false,
  };
});

let query = '';
const replace = vi.fn((href: string) => {
  query = href.split('?')[1] ?? '';
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams(query),
}));

vi.mock('../DeleteEntityButton.actions', () => ({
  deleteEntity: vi.fn(),
}));

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(true), dialog: null }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

import EntityList from '../EntityList';
import SortableHeader from '../SortableHeader';
import { withPermissions } from './permissionTestUtils';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  hydrateLookupFieldOptions.mockResolvedValue({});
  listViewPreferences.mockResolvedValue([]);
  resolveObjectLabelInfo.mockResolvedValue({});
  query = 'sort=Name&q=ana';
  // The sorted page is refused; without the sort the list loads.
  listRecords.mockImplementation(async (input: { sort?: string[] }) => {
    if (input.sort) {
      throw Object.assign(new Error('Unknown sort key: Name'), { code: 'INVALID_SORT_KEY' });
    }
    return { items: [], nextCursor: null, pageSize: 20 };
  });
  listFields.mockResolvedValue([
    {
      id: 'f1', objectId: 'obj-1', apiName: 'Name', label: 'Name', kind: 'text',
      required: false, isUnique: false, defaultValue: null, config: null,
      isIndexed: false, isActive: true, displayOrder: 0, version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]);
});

const header = () => (
  <table>
    <thead>
      <tr>
        <SortableHeader fieldApiName="Name" label="Nombre" fieldId="f1" objectApiName="Customer" />
      </tr>
    </thead>
  </table>
);

describe('EntityList — sort rejection is visible to the user', () => {
  it('says it without internal names and stops claiming that order', async () => {
    const column = render(header());
    const th = () => screen.getByRole('columnheader', { name: 'Nombre' });
    expect(th().getAttribute('aria-sort')).toBe('ascending');

    const jsx = await EntityList({
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ sort: 'Name', q: 'ana' }),
    });
    render(withPermissions(jsx as React.ReactElement));

    expect(toastMock.mock.calls).toEqual([
      [
        {
          type: 'info',
          title: 'No se pudo ordenar por esta columna',
          description: 'Se muestra el orden de siempre.',
        },
      ],
    ]);
    expect(replace).toHaveBeenCalledWith('/sellium/customers?q=ana', { scroll: false });
    column.rerender(header());
    expect(screen.getAllByRole('columnheader', { name: 'Nombre' })[0]!.getAttribute('aria-sort')).toBe(
      'none',
    );
  });
});
