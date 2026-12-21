// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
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
  hydrateLookupFieldOptions.mockResolvedValue({});
  listViewPreferences.mockResolvedValue([]);
  resolveObjectLabelInfo.mockResolvedValue({});
  listRecords.mockResolvedValue({
    items: [
      {
        id: 'r1',
        objectId: 'obj-1',
        data: { Name: 'ACME' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        createdBy: 'user-1',
        lastModifiedBy: 'user-1',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
  });
});

function makeField(overrides: Record<string, unknown>) {
  return {
    id: overrides.id ?? `f_${Math.random().toString(36).slice(2, 8)}`,
    objectId: 'obj-1',
    apiName: overrides.apiName,
    label: overrides.label ?? overrides.apiName,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: null,
    isIndexed: false,
    isActive: true,
    displayOrder: overrides.displayOrder ?? 0,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const FAMILY_OPTIONS = [
  { value: 'cat-a', label: 'Categoria A' },
  { value: 'cat-b', label: 'Categoria B' },
];

describe('EntityList filter panel lookup options', () => {
  it('offers a select of names for a lookup field (options reach the panel through the list chrome)', async () => {
    const fields = [
      makeField({ id: 'n', apiName: 'Name', label: 'Nombre', displayOrder: 0 }),
      makeField({ id: 'fam', apiName: 'familyId', label: 'Categoría', kind: 'lookup', displayOrder: 3 }),
    ];
    listFields.mockResolvedValue(fields);
    hydrateLookupFieldOptions.mockImplementation(
      async (requested: Array<{ apiName: string }>) =>
        requested.some((f) => f.apiName === 'familyId') ? { familyId: FAMILY_OPTIONS } : {},
    );

    const jsx = await EntityList({
      grants: readGrants('Product', ['Name', 'familyId']),
      objectKey: 'Product',
      slug: 'products',
      searchParams: Promise.resolve({}),
    });
    render(withPermissions(jsx as React.ReactElement));

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.change(screen.getByLabelText(/^Campo de la condición/), {
      target: { value: 'familyId' },
    });

    const value = screen.getByLabelText(/^Valor de Categoría/);
    expect(value.tagName).toBe('SELECT');
    expect(screen.getByRole('option', { name: 'Categoria A' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Categoria B' })).toBeTruthy();
  });
});
