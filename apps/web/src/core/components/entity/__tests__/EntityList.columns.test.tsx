// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityList.columns.test.tsx — column density regression.
//
// Bug context: previously `MAX_PRIMARY_COLUMNS=6` AND `primaryListFields()`
// truncated the field set to that cap even when many more fields were
// readable. The result was that an object with 12 readable fields would
// still show only 6 columns out of the box, and the operator had to open
// the column picker (or save a view with `?fields=...`) to see the rest.
// That violated the Salesforce-like "generic listing surface" contract:
// adding a new object should NOT require column configuration to render
// the whole readable schema.
//
// New contract (PR-derived):
//   - `MAX_PRIMARY_COLUMNS = 10` (the absolute ceiling).
//   - The default projection (no `?fields=`, no saved view) returns every
//     readable field, sorted by `displayOrder`, with Name and Status kept
//     in their first two slots. The slice(0, MAX) only kicks in when the
//     readable field count genuinely exceeds the cap.
//   - An explicit projection (URL `?fields=` or a saved view) still
//     wins; this contract only governs the out-of-the-box default.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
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
import { readGrants, withPermissions } from './permissionTestUtils';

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

// Rendering inside an async `act` lets the effects (and the promises they start) settle
// before the assertions, and unmounting afterwards leaves nothing for React's scheduler to run
// once the test environment is torn down ("window is not defined").
afterEach(async () => {
  await act(async () => {
    cleanup();
  });
});

async function renderSettled(ui: React.ReactElement): Promise<void> {
  await act(async () => {
    render(ui);
  });
}

// Build a FieldDefinition using apiNames that are NOT in FIELD_LABEL_ES, so
// the visible label is just `label` (what we pass in). Keeps assertions
// independent of i18n lookup tables.
const UNTRANSLATED_PREFIX = 'X_';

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

/**
 * Resolve the column apiNames that actually rendered, by reading the test
 * hooks that SortableHeader and SortableHeaderInteractive stamp on each
 * sortable <th>. This is i18n-stable: the contract is about WHICH columns
 * appear, not how they are translated to Spanish.
 */
function renderedColumnApiNames(): string[] {
  const buttons = document.querySelectorAll(
    '[data-testid^="sortable-header-"]',
  );
  const out: string[] = [];
  for (const btn of Array.from(buttons)) {
    // data-testid pattern is `sortable-header-${fieldId}`. The apiName
    // is also rendered into the icon title / aria-sort, but the cleanest
    // assertion is by counting: the rendered N buttons == the chosen N.
    out.push(btn.getAttribute('data-testid') ?? '');
  }
  return out;
}

describe('EntityList column density (out-of-the-box default)', () => {
  it('shows ALL readable fields by default when there are 4 readable fields', async () => {
    const fields = [
      makeField({ id: 'A', apiName: `${UNTRANSLATED_PREFIX}Name`, displayOrder: 0 }),
      makeField({ id: 'B', apiName: `${UNTRANSLATED_PREFIX}Status`, displayOrder: 1 }),
      makeField({ id: 'C', apiName: `${UNTRANSLATED_PREFIX}Owner`, displayOrder: 2 }),
      makeField({ id: 'D', apiName: `${UNTRANSLATED_PREFIX}Region`, displayOrder: 3 }),
    ];
    listFields.mockResolvedValue(fields);

    const jsx = await EntityList({
      grants: readGrants('Customer', (await listFields()).map((f: { apiName: string }) => f.apiName)),
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({}),
    });
    await renderSettled(withPermissions(jsx as React.ReactElement));

    // 4 sortable headers, one per field. (Plus the Acciones <th> at the
    // end, which is not a SortableHeader — counted via testid above.)
    expect(renderedColumnApiNames().length).toBe(4);
  });

  it('shows all 8 readable fields when there are 8 readable fields (was capped at 6)', async () => {
    const apiNames = Array.from({ length: 8 }, (_, i) => `${UNTRANSLATED_PREFIX}Field${i}`);
    const fields = apiNames.map((apiName, idx) =>
      makeField({ id: `id_${idx}`, apiName, displayOrder: idx }),
    );
    listFields.mockResolvedValue(fields);

    const jsx = await EntityList({
      grants: readGrants('Customer', (await listFields()).map((f: { apiName: string }) => f.apiName)),
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({}),
    });
    await renderSettled(withPermissions(jsx as React.ReactElement));

    expect(renderedColumnApiNames().length).toBe(8);
  });

  it('caps the default projection at MAX_PRIMARY_COLUMNS=10 when there are 25 readable fields', async () => {
    const apiNames = Array.from({ length: 25 }, (_, i) =>
      `${UNTRANSLATED_PREFIX}Field${i}`,
    );
    const fields = apiNames.map((apiName, idx) =>
      makeField({ id: `id_${idx}`, apiName, displayOrder: idx }),
    );
    listFields.mockResolvedValue(fields);

    const jsx = await EntityList({
      grants: readGrants('Customer', (await listFields()).map((f: { apiName: string }) => f.apiName)),
      objectKey: 'Customer',
      slug: 'customers',
      searchParams: Promise.resolve({}),
    });
    await renderSettled(withPermissions(jsx as React.ReactElement));

    expect(renderedColumnApiNames().length).toBe(10);
  });

  it('honours an explicit `?fields=` projection (does not apply the new default)', async () => {
    const apiNames = Array.from({ length: 8 }, (_, i) => `${UNTRANSLATED_PREFIX}Field${i}`);
    const fields = apiNames.map((apiName, idx) =>
      makeField({ id: `id_${idx}`, apiName, displayOrder: idx }),
    );
    listFields.mockResolvedValue(fields);

    const jsx = await EntityList({
      grants: readGrants('Customer', (await listFields()).map((f: { apiName: string }) => f.apiName)),
      objectKey: 'Customer',
      slug: 'customers',
      // Explicit 2-column projection. Default must NOT widen it.
      searchParams: Promise.resolve({
        fields: `${UNTRANSLATED_PREFIX}Field0,${UNTRANSLATED_PREFIX}Field1`,
      }),
    });
    await renderSettled(withPermissions(jsx as React.ReactElement));

    expect(renderedColumnApiNames().length).toBe(2);
  });
});
