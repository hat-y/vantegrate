// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityList.test.tsx — unit tests for EntityList (REQ-GEN-004).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

// Mock customObjectsClient at the module boundary.
vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: vi.fn(),
  listRecords: vi.fn(),
  hydrateLookupFieldOptions: vi.fn().mockResolvedValue({}),
}));

vi.mock('../DeleteEntityButton.actions', () => ({
  deleteEntity: vi.fn(),
}));

// DeleteEntityButton now uses the in-app ConfirmDialog + Toast; mock both so
// the legacy list-row rendering tests don't need a provider.
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(true), dialog: null }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

// Mock next/navigation so the CreateEntityButton (which calls useRouter for
// router.refresh after a successful create) and the EntityListToolbar (which
// calls useRouter / usePathname / useSearchParams for the URL searchParams
// state) render in jsdom tests.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams(''),
}));

import EntityList from '../EntityList';
import { readGrants } from './permissionTestUtils';
import { listFields, listRecords } from '@/core/lib/customObjectsClient';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { CustomObjectError } from '@/core/types/customObjects';
import { withPermissions } from './permissionTestUtils';

function renderList(jsx: React.ReactElement) {
  return render(withPermissions(jsx));
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: overrides.id ?? 'f-1',
    objectId: 'obj-1',
    apiName: overrides.apiName ?? 'Name',
    label: overrides.label ?? 'Name',
    kind: overrides.kind ?? 'text',
    required: overrides.required ?? false,
    isUnique: overrides.isUnique ?? false,
    defaultValue: overrides.defaultValue ?? null,
    config: overrides.config ?? null,
    isIndexed: overrides.isIndexed ?? false,
    isActive: overrides.isActive ?? true,
    displayOrder: overrides.displayOrder ?? 1,
    version: overrides.version ?? 1,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
  };
}

function makeRecord(id: string, data: Record<string, unknown>): RecordEnvelope {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EntityList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
  });

  // (a) Columns derived from fields, sorted by displayOrder.

  it('renders columns from field labels sorted by displayOrder', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', label: 'Nombre', displayOrder: 2 }),
      makeField({ id: 'f2', label: 'ID', displayOrder: 0 }),
      makeField({ id: 'f3', label: 'Estado', displayOrder: 1 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('r1', { Nombre: 'ACME', ID: '001', Estado: 'Activo' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    // Table is present.
    expect(screen.getByTestId('entity-list-table')).toBeDefined();

    // Checkbox select + ID / Estado / Nombre / Acciones.
    const headers = screen.getAllByRole('columnheader');
    expect(headers).toHaveLength(5);
    expect(headers[1].textContent).toBe('ID');
    expect(headers[2].textContent).toBe('Estado');
    expect(headers[3].textContent).toBe('Nombre');
    expect(headers[4].textContent).toBe('Acciones');
  });

  it('renders row cells with click-through links', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('rec-123', { Name: 'ACME Corp' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    const link = screen.getByRole('link', { name: 'ACME Corp' });
    expect(link).toBeDefined();
    expect(link.getAttribute('href')).toBe('/sellium/customers/rec-123');
  });

  it('renders status values as semantic badges and an actions menu trigger', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'status-field', apiName: 'status', label: 'Estado', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('rec-123', { status: 'active' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Product', ['Name', 'status']), objectKey: 'Product', slug: 'products' });
    renderList(jsx as React.ReactElement);

    const badge = screen.getByText('Active');
    expect(badge.className).toContain('bg-primary-soft');
    expect(badge.className).toContain('text-primary');
    expect(screen.getByTestId('entity-actions-trigger')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Eliminar' })).toBeNull();
  });

  // (b) Empty-state path.

  it('renders empty state when list is empty', async () => {
    vi.mocked(listFields).mockResolvedValue([
      makeField({ id: 'f1', label: 'Name' }),
    ]);
    vi.mocked(listRecords).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    expect(screen.getByTestId('entity-list-empty')).toBeDefined();
    expect(screen.queryByTestId('entity-list-table')).toBeNull();
  });

  // (c1) Slide 5 of feat/entity-form-prod-readiness: the "+ Nuevo"
  //      entry point is now a client-side button (CreateEntityButton)
  //      that opens a modal in create mode. There is no <Link> to
  //      ?mode=create any more; the URL does not change when the user
  //      starts a create flow. The server component still owns the
  //      schema pre-fetch and threads the fields down to the button.

  it('renders a "+ Nuevo" button (NOT a link) when records are present', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('rec-1', { Name: 'ACME' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    // The button renders as a real <button>, not an <a>.
    const newButton = screen.getByRole('button', { name: '+ Nuevo' });
    expect(newButton).toBeDefined();
    expect(newButton.tagName).toBe('BUTTON');

    // No link with href "?mode=create" exists in the rendered tree.
    const modeCreateLinks = document.querySelectorAll('a[href*="mode=create"]');
    expect(modeCreateLinks.length).toBe(0);
  });

  // (c2) EmptyState also exposes a "+ Nuevo" entry point so users can
  //      create the first record without leaving the list surface.

  it('renders a "+ Nuevo" button inside the empty state', async () => {
    vi.mocked(listFields).mockResolvedValue([
      makeField({ id: 'f1', label: 'Name' }),
    ]);
    vi.mocked(listRecords).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    const empty = screen.getByTestId('entity-list-empty');
    expect(empty).toBeDefined();

    const newButton = screen.getByRole('button', { name: '+ Nuevo' });
    expect(newButton).toBeDefined();
    expect(newButton.tagName).toBe('BUTTON');
  });

  // (d) No branching on objectKey - verify same rendering for two distinct keys.

  it('produces the same structure for two different objectKeys', async () => {
    const fieldsA: FieldDefinition[] = [
      makeField({ id: 'a1', label: 'Campo A', displayOrder: 0 }),
    ];
    const fieldsB: FieldDefinition[] = [
      makeField({ id: 'b1', label: 'Campo B', displayOrder: 0 }),
    ];

    vi.mocked(listFields).mockResolvedValueOnce(fieldsA);
    vi.mocked(listRecords).mockResolvedValueOnce({
      items: [makeRecord('r1', { 'Campo A': 'Valor' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsxA = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    const { unmount: unmountA } = renderList(jsxA as React.ReactElement);
    expect(screen.getByTestId('entity-list-table')).toBeDefined();
    expect(screen.getByText('Campo A')).toBeDefined();
    unmountA();

    // Clean for second render.
    vi.clearAllMocks();

    vi.mocked(listFields).mockResolvedValueOnce(fieldsB);
    vi.mocked(listRecords).mockResolvedValueOnce({
      items: [makeRecord('r2', { 'Campo B': 'Otro' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsxB = await EntityList({ grants: readGrants('Product', ['Name', 'status']), objectKey: 'Product', slug: 'products' });
    renderList(jsxB as React.ReactElement);
    expect(screen.getByTestId('entity-list-table')).toBeDefined();
    expect(screen.getByText('Campo B')).toBeDefined();
  });

  it('marks rows aria-disabled when canRead is false', async () => {
    vi.mocked(listFields).mockResolvedValue([
      makeField({ id: 'f1', apiName: 'Name', label: 'Nombre' }),
    ]);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('r1', { Name: 'Acme' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({
      grants: readGrants('Customer', ['Name', 'status']),
      objectKey: 'Customer',
      slug: 'customers',
      canRead: false,
    });
    renderList(jsx as React.ReactElement);

    const row = screen.getByText('Acme').closest('tr');
    expect(row?.getAttribute('aria-disabled')).toBe('true');
    expect(row?.getAttribute('title')).toMatch(/permiso/i);
    expect(row?.className).toMatch(/pointer-events-none/);
  });

  // (e) INVALID_SORT_KEY fallback. When the backend rejects the default
  //     sort key (e.g. 'createdAt' vs 'created_at'), EntityList must
  //     fall back to a no-sort call so the user still sees the list.

  it('falls back to no-sort when the backend rejects the default sort key', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);

    // First call (with sort) throws INVALID_SORT_KEY — the contract
    // mismatch we see in prod when the backend expects snake_case.
    const invalidSortError = new CustomObjectError(
      422,
      'INVALID_SORT_KEY',
      'Unknown sort key: createdAt',
    );
    vi.mocked(listRecords).mockImplementationOnce(async () => {
      throw invalidSortError;
    });
    // Second call (no sort) returns the records.
    vi.mocked(listRecords).mockResolvedValueOnce({
      items: [makeRecord('rec-1', { Name: 'ACME' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Product', ['Name', 'status']), objectKey: 'Product', slug: 'products' });
    renderList(jsx as React.ReactElement);

    // The list rendered using the fallback result, not the error.
    expect(screen.getByTestId('entity-list-table')).toBeDefined();
    expect(screen.getByRole('link', { name: 'ACME' })).toBeDefined();

    // Both calls were attempted: the first with sort, the second without.
    expect(listRecords).toHaveBeenCalledTimes(2);
    const firstArgs = vi.mocked(listRecords).mock.calls[0][0] as { sort?: string[] };
    const secondArgs = vi.mocked(listRecords).mock.calls[1][0] as { sort?: string[] };
    expect(firstArgs.sort).toEqual(['-createdAt']);
    expect(secondArgs.sort).toBeUndefined();
  });

  // (e2) CURSOR_UNSTABLE_SORT — only the cursor page (search) can emit it.
  //      Retry on the cursor page without the sort so `q` keeps working.

  it('retries the cursor page without the sort when search hits an unstable sort key', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0, isIndexed: true }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);

    vi.mocked(listRecords).mockImplementationOnce(async () => {
      throw new CustomObjectError(
        422,
        'CURSOR_UNSTABLE_SORT',
        'Field "shortDescription" is not indexed and cannot be used as a cursor sort key',
      );
    });
    vi.mocked(listRecords).mockResolvedValueOnce({
      items: [makeRecord('rec-1', { Name: 'Widget' })],
      nextCursor: null,
      pageSize: 20,
    } as never);

    const jsx = await EntityList({
      grants: readGrants('Product', ['Name', 'status']),
      objectKey: 'Product',
      slug: 'products',
      searchParams: Promise.resolve({ sort: 'shortDescription', q: 'wid' }),
    });
    renderList(jsx as React.ReactElement);

    expect(screen.getByRole('link', { name: 'Widget' })).toBeDefined();
    expect(listRecords).toHaveBeenCalledTimes(2);
    const firstArgs = vi.mocked(listRecords).mock.calls[0][0] as Record<string, unknown>;
    const secondArgs = vi.mocked(listRecords).mock.calls[1][0] as Record<string, unknown>;
    expect(firstArgs.sort).toEqual(['shortDescription']);
    expect(firstArgs.legacy).toBeUndefined();
    expect(firstArgs.limit).toBe(20);
    expect(secondArgs.sort).toBeUndefined();
    expect(secondArgs.q).toBe('wid');
    expect(secondArgs.legacy).toBeUndefined();
  });

  // (f) Non-sort errors must still propagate so the error boundary can
  //     handle them — we do NOT want to swallow 4xx/5xx silently.

  it('propagates non-sort errors', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);

    const otherError = new CustomObjectError(500, 'INTERNAL_ERROR', 'boom');
    vi.mocked(listRecords).mockRejectedValueOnce(otherError);

    await expect(
      EntityList({ objectKey: 'Product', slug: 'products' }),
    ).rejects.toBe(otherError);
  });

  // (g) Pedido list: the primary column renders the readable orderNumber
  //     (e.g. `ORD-2026-042`) — never the UUID-derived `Pedido abc...`
  //     placeholder. The link is styled as a code reference (font-mono /
  //     text-xs) so a string of mixed-case letters / digits / hyphens
  //     stays scannable in a dense list.

  it('renders the orderNumber as the primary Pedido reference (font-mono)', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [
        makeRecord('rec-1', {
          Name: 'ORD-2026-042',
          orderNumber: 'ORD-2026-042',
        }),
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Order', ['Name', 'status']), objectKey: 'Order', slug: 'orders' });
    renderList(jsx as React.ReactElement);

    const link = screen.getByRole('link', { name: 'ORD-2026-042' });
    expect(link).toBeDefined();
    expect(link.textContent).toBe('ORD-2026-042');
    // The link points at the UUID-based detail route — the orderNumber
    // is the visible identifier, not a URL slug (the backend exposes the
    // canonical /orders/:uuid endpoint, and switching the route would
    // require a backend lookup-by-orderNumber endpoint out of scope here).
    expect(link.getAttribute('href')).toBe('/sellium/orders/rec-1');
    expect(link.className).toContain('font-mono');
    expect(link.className).toContain('text-xs');
  });

  // (h) Non-code-shaped primary values (Customer.Name, Product.Name) must
  //     NOT pick up the mono styling — the rule fires only when the
  //     displayed value looks like a reference code.

  it('does not apply mono styling to non-code primary names', async () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'Name', label: 'Name', displayOrder: 0 }),
    ];
    vi.mocked(listFields).mockResolvedValue(fields);
    vi.mocked(listRecords).mockResolvedValue({
      items: [makeRecord('rec-1', { Name: 'ACME Corp' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const jsx = await EntityList({ grants: readGrants('Customer', ['Name', 'status']), objectKey: 'Customer', slug: 'customers' });
    renderList(jsx as React.ReactElement);

    const link = screen.getByRole('link', { name: 'ACME Corp' });
    expect(link.className).not.toContain('font-mono');
    expect(link.className).not.toContain('text-xs');
  });
});
