// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityList.hydrate.test.tsx — load-time regression.
//
// Bug context: previously, EntityList always awaited
// `hydrateLookupFieldOptions(fields, items)` with the FULL field set. That meant
// the first paint waited on every lookup target lookup list + per-ID record
// fetch across the whole object, even when most of those fields were NOT
// visible in the current column selection. For objects with many lookup
// fields, this added a full waterfall of N lookups × (1 listObjects + N
// listRecords) requests BEFORE the table was allowed to render.
//
// Contract: hydrate should only be asked to resolve lookup options for the
// fields the user actually sees in the current column selection. Hidden
// fields stay cold until they become visible.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

// Mock customObjectsClient at the module boundary.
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
    isInvalidSortKey: () => false,
    isCursorUnstableSort: () => false,
  };
});

vi.mock('@/core/lib/registry/objectLabels', () => ({
  resolveObjectLabelInfo: (...args: unknown[]) => resolveObjectLabelInfo(...args),
}));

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
  useToast: () => ({ toast: vi.fn() }),
}));

import EntityList from '../EntityList';
import { readGrants } from './permissionTestUtils';
import { withPermissions } from './permissionTestUtils';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  // Default: hydrate resolves to {} immediately so the test can pin behaviour.
  hydrateLookupFieldOptions.mockResolvedValue({});
  listViewPreferences.mockResolvedValue([]);
  resolveObjectLabelInfo.mockResolvedValue({});
  listRecords.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
  });
});

function makeField(overrides: Record<string, unknown>) {
  return {
    id: overrides.id ?? 'f-1',
    objectId: 'obj-1',
    apiName: overrides.apiName ?? 'Name',
    label: overrides.label ?? 'Name',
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
    ...overrides,
  };
}

describe('EntityList hydrate scope', () => {
  it('only asks hydrate to resolve visible columns, not the full field set', async () => {
    // 6 fields total, but only the first 4 are visible via `?fields=`.
    const fields = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
      makeField({ id: 'f2', apiName: 'Status', label: 'Status', displayOrder: 1 }),
      makeField({ id: 'f3', apiName: 'Owner', label: 'Owner', displayOrder: 2 }),
      makeField({
        id: 'f4',
        apiName: 'Region',
        label: 'Region',
        displayOrder: 3,
        kind: 'lookup',
      }),
      makeField({ id: 'f5', apiName: 'Secret', label: 'Secret', displayOrder: 4 }),
      makeField({
        id: 'f6',
        apiName: 'HiddenLookup',
        label: 'Hidden',
        displayOrder: 5,
        kind: 'lookup',
      }),
    ];
    listFields.mockResolvedValue(fields);

    // URL selection: only the first 4 fields. `f5` (Secret) and `f6`
    // (HiddenLookup) are NOT in the URL → must NOT be hydrated.
    const jsx = await EntityList({
      grants: readGrants('Customer', ['Name', 'Status', 'Owner', 'Region', 'Secret', 'HiddenLookup']),
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({ fields: 'Name,Status,Owner,Region' }),
    });
    render(withPermissions(jsx as React.ReactElement));

    // The hydrate call MUST have happened.
    expect(hydrateLookupFieldOptions).toHaveBeenCalled();
    const hydratedFields = hydrateLookupFieldOptions.mock.calls[0]![0] as Array<{
      apiName: string;
    }>;

    const visibleApiNames = hydratedFields.map((f) => f.apiName).sort();
    // `Secret` and `HiddenLookup` MUST NOT appear.
    expect(visibleApiNames).not.toContain('Secret');
    expect(visibleApiNames).not.toContain('HiddenLookup');
    // `Name`/`Status`/`Owner`/`Region` MUST appear.
    expect(visibleApiNames).toContain('Name');
    expect(visibleApiNames).toContain('Region');
  });
});
