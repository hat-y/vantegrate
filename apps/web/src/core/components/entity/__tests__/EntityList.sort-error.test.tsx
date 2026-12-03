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
// New contract:
//   - When the backend rejects the requested sort key, a non-modal toast
//     surfaces the backend's message inline, so the user can see exactly
//     which column failed.
//   - The visual indicator (header arrow) clears from the failing column,
//     matching the "this sort is not active" reality.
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

vi.mock('@/custom/lib/customObjectsClient', () => ({
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
  hydrateLookupFieldOptions: (...args: unknown[]) =>
    hydrateLookupFieldOptions(...args),
  resolveObjectLabelInfo: (...args: unknown[]) => resolveObjectLabelInfo(...args),
  getRecord: vi.fn(),
}));

vi.mock('@/custom/lib/viewPreferencesClient', () => ({
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
}));

vi.mock('@/core/lib/registry/objectLabels', () => ({
  resolveObjectLabelInfo: (...args: unknown[]) => resolveObjectLabelInfo(...args),
}));

vi.mock('@/custom/types/customObjects', async (importOriginal) => {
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams(''),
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
import { withPermissions } from './permissionTestUtils';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  hydrateLookupFieldOptions.mockResolvedValue({});
  listViewPreferences.mockResolvedValue([]);
  resolveObjectLabelInfo.mockResolvedValue({});
  // Always reject with InvalidSortKey so the fallback path (which also
  // rejects) surfaces the toast contract.
  listRecords.mockRejectedValue(
    Object.assign(new Error('Unknown sort key: foo'), {
      code: 'INVALID_SORT_KEY',
    }),
  );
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

describe('EntityList — sort rejection is visible to the user', () => {
  it('surfaces a non-modal toast when the backend rejects the sort (any path)', async () => {
    const jsx = await EntityList({
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ sort: 'foo' }),
    });

    // The list renders even though the requested sort was rejected by the
    // backend, AND the user gets a toast with the offending key. The render
    // path does NOT throw — the listing surface stays operable.
    await render(withPermissions(jsx as React.ReactElement));

    // Toast surfaced with an actionable message — the user can see which
    // column failed to sort.
    expect(toastMock).toHaveBeenCalledTimes(1);
    const call = toastMock.mock.calls[0]![0] as { title: string; description: string };
    expect(call.title.toLowerCase()).toMatch(/no se puede ordenar|sort|columna/);
    expect(call.description.toLowerCase()).toContain('foo');
  });
});
