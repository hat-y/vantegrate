// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityDetailLayout.test.tsx — consolidated coverage for the new
// header/content/sidebar components of the detail view.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn(async () => true), dialog: null }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('../InlineEdit.actions', () => ({
  inlinePatchRecordAction: vi.fn().mockResolvedValue({ kind: 'ok', nextValue: null }),
}));

import EntityDetailHeader from '../EntityDetailHeader';
import EntityDetailContent from '../EntityDetailContent';
import EntityDetailSidebar from '../EntityDetailSidebar';
import EntityDetailLayout from '../EntityDetailLayout';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import { withPermissions } from './permissionTestUtils';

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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeRecord(overrides: Partial<RecordEnvelope> = {}): RecordEnvelope {
  return {
    id: overrides.id ?? 'rec-1',
    objectId: 'obj-1',
    data: overrides.data ?? { Name: 'ACME' },
    createdAt: overrides.createdAt ?? '2026-01-01T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-15T12:00:00.000Z',
    deletedAt: null,
    createdBy: 'alice',
    lastModifiedBy: 'bob',
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EntityDetailHeader', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('renders the record label as the title and a breadcrumb', () => {
    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Customer"
          slug="customers"
          record={makeRecord({ data: { Name: 'ACME Corp' } })}
          fields={[]}
        />,
      ),
    );

    expect(screen.getByRole('heading', { level: 1, name: 'ACME Corp' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: /migas de pan/i })).toBeTruthy();
  });

  it('renders the status badge when a status picklist is present and has a value', () => {
    const fields = [makeField({ id: 's-1', apiName: 'status', label: 'Status', kind: 'picklist' })];
    fields[0].config = { options: [{ value: 'borrador', label: 'Borrador' }] };

    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Order"
          slug="orders"
          record={makeRecord({ data: { Name: 'O1', status: 'borrador' } })}
          fields={fields}
        />,
      ),
    );

    expect(screen.getByRole('list', { name: 'Estado' }).textContent).toContain('Borrador');
  });

  it('renders the actions menu when a record is present and calls onEdit from Editar', async () => {
    const onClick = vi.fn();
    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Order"
          slug="orders"
          record={makeRecord()}
          fields={[]}
          onEditClick={onClick}
        />,
      ),
    );

    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    fireEvent.click(screen.getByTestId('entity-actions-edit'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('still renders the actions menu when onEditClick is omitted (delete-only)', () => {
    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Order"
          slug="orders"
          record={makeRecord()}
          fields={[]}
        />,
      ),
    );

    expect(screen.getByTestId('entity-actions-trigger')).toBeDefined();
    expect(screen.queryByTestId('entity-detail-edit-button')).toBeNull();
  });

  it('does not render a highlight strip for populated business fields', () => {
    const fields = [
      makeField({ id: 'f-name', apiName: 'Name', label: 'Name', displayOrder: 1 }),
      makeField({
        id: 'f-email',
        apiName: 'email',
        label: 'Email',
        displayOrder: 2,
      }),
      makeField({
        id: 'f-status',
        apiName: 'status',
        label: 'Status',
        kind: 'picklist',
        displayOrder: 3,
      }),
    ];
    fields[2].config = { options: [{ value: 'active', label: 'Activo' }] };

    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Customer"
          slug="customers"
          record={makeRecord({
            data: { Name: 'ACME', email: 'a@b.com', status: 'active' },
          })}
          fields={fields}
          recordData={{ Name: 'ACME', email: 'a@b.com', status: 'active' }}
          onFieldSaved={vi.fn()}
          canEdit
        />,
      ),
    );

    expect(screen.queryByTestId('entity-detail-highlight-fields')).toBeNull();
    expect(screen.queryByTestId('inline-highlight-email-trigger')).toBeNull();
    expect(screen.getByTestId('status-path')).toBeTruthy();
  });
});
describe('EntityDetailContent', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('renders Detalles fields with inline edit triggers when canEdit', () => {
    const fields = [
      makeField({ id: 'f-name', apiName: 'Name', label: 'Name', displayOrder: 1 }),
      makeField({ id: 'f-customer', apiName: 'customerId', label: 'Customer', kind: 'lookup', displayOrder: 2 }),
      makeField({ id: 'f-qty', apiName: 'qty', label: 'Qty', kind: 'number', displayOrder: 3 }),
      makeField({ id: 'f-notes', apiName: 'notes', label: 'Notas', kind: 'text', displayOrder: 4 }),
    ];
    const record = makeRecord({
      data: {
        Name: 'Widget',
        customerId: 'rec-c1',
        qty: 5,
        notes: '',
        createdBy: 'should-not-render',
      },
    });

    render(
      withPermissions(
        <EntityDetailContent
          record={record}
          fields={fields}
          recordId="rec-1"
          objectKey="Order"
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
        />,
        {
          grants: ['customers:read', 'customers:edit', 'customers.notes:edit'],
        },
      ),
    );

    // Name is the page title — not repeated in Detalles.
    expect(screen.queryByTestId('inline-detail-Name-trigger')).toBeNull();
    // Lookups (Cliente) and Pedido line fields live in Relacionados, not Detalles.
    expect(screen.queryByText('Cliente')).toBeNull();
    expect(screen.queryByTestId('inline-detail-customerId-trigger')).toBeNull();
    expect(screen.queryByTestId('inline-detail-qty-trigger')).toBeNull();
    // Only empty notes remain → hollow state invites completing the profile.
    expect(screen.queryByTestId('inline-detail-notes-trigger')).toBeNull();
    expect(screen.getByTestId('entity-detail-complete-profile')).toBeTruthy();
    fireEvent.click(screen.getByTestId('entity-detail-complete-profile'));
    expect(screen.getByText('Notas')).toBeTruthy();
    expect(screen.getByTestId('inline-detail-notes-trigger')).toBeTruthy();
    expect(screen.queryByText('createdBy')).toBeNull();
    expect(screen.queryByTestId('entity-detail-edit-hint')).toBeNull();
  });

  it('keeps email inline-editable when Name FLS is read-only', () => {
    const fields = [
      makeField({ id: 'f-name', apiName: 'Name', label: 'Name', displayOrder: 1 }),
      makeField({ id: 'f-email', apiName: 'email', label: 'Email', displayOrder: 2 }),
      makeField({ id: 'f-phone', apiName: 'phone', label: 'Teléfono', displayOrder: 3 }),
    ];
    const record = makeRecord({
      data: { Name: 'Acme', email: 'a@b.com', phone: '123' },
    });

    render(
      withPermissions(
        <EntityDetailContent
          record={record}
          fields={fields}
          recordId="rec-1"
          objectKey="Customer"
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
        />,
        {
          grants: [
            'customers:read',
            'customers:write',
            'customers.Name:read',
            'customers.email:read',
            'customers.email:edit',
          ],
        },
      ),
    );

    expect(screen.getByTestId('inline-detail-email-trigger')).toBeTruthy();
    expect(screen.queryByTestId('inline-detail-phone-trigger')).toBeNull();
  });

  it('shows Completar perfil only when every business field is empty', () => {
    const fields = [
      makeField({ id: 'f-name', apiName: 'Name', label: 'Name', displayOrder: 1 }),
      makeField({
        id: 'f-status',
        apiName: 'status',
        label: 'Status',
        kind: 'picklist',
        displayOrder: 2,
      }),
      makeField({ id: 'f-email', apiName: 'email', label: 'Email', displayOrder: 3 }),
    ];
    const record = makeRecord({ data: { Name: 'ACME', status: 'active', email: '' } });

    render(
      withPermissions(
        <EntityDetailContent
          record={record}
          fields={fields}
          recordId="rec-1"
          objectKey="Customer"
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
        />,
        {
          grants: ['customers:read', 'customers:edit', 'customers.email:edit'],
        },
      ),
    );

    expect(screen.getByTestId('entity-detail-hollow')).toBeTruthy();
    expect(screen.getByTestId('entity-detail-complete-profile')).toBeTruthy();
    expect(screen.queryByTestId('inline-detail-email-trigger')).toBeNull();
  });
});

describe('EntityDetailSidebar', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('renders created/updated audit timestamps when present', () => {
    render(<EntityDetailSidebar record={makeRecord({ id: 'rec-42' })} />);

    expect(screen.getByText('Información del sistema')).toBeTruthy();
    expect(screen.getByText('Creado')).toBeTruthy();
    expect(screen.getByText('Actualizado')).toBeTruthy();
    // UUID actor/id rows stay hidden until names resolve.
    expect(screen.queryByText('Creado por')).toBeNull();
    expect(screen.queryByText('Modificado por')).toBeNull();
    expect(screen.queryByText('alice')).toBeNull();
    expect(screen.queryByText('bob')).toBeNull();
  });

  it('renders gracefully when the record is null', () => {
    render(<EntityDetailSidebar record={null} />);
    expect(screen.getByTestId('entity-detail-sidebar')).toBeTruthy();
  });
});

describe('EntityDetailLayout', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('«/» on a record page opens «Buscar pantalla» ready to type', async () => {
    const record = makeRecord({ data: { Name: 'ACME' } });
    render(
      withPermissions(
        <>
          <GlobalSearch />
          <EntityDetailLayout
            objectKey="Order"
            slug="orders"
            recordId="rec-1"
            record={record}
            fields={[makeField({ apiName: 'Name', label: 'Name' })]}
            recordData={record.data}
            onFieldSaved={vi.fn()}
            canEdit
            onEditClick={vi.fn()}
          />
        </>,
      ),
    );
    fireEvent.keyDown(document.body, { key: '/' });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar pantalla' })),
    );
  });

  it('composes header, content, and sidebar in the documented order', () => {
    const onEdit = vi.fn();
    const fields = [makeField({ apiName: 'Name', label: 'Name' })];
    const record = makeRecord({ data: { Name: 'ACME' } });

    render(
      withPermissions(
        <EntityDetailLayout
          objectKey="Order"
          slug="orders"
          recordId="rec-1"
          record={record}
          fields={fields}
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
          onEditClick={onEdit}
        />,
      ),
    );

    expect(screen.getByTestId('entity-detail-layout')).toBeTruthy();
    expect(screen.getByTestId('entity-detail-header')).toBeTruthy();
    expect(screen.getByTestId('entity-detail-content')).toBeTruthy();
    expect(screen.getByTestId('entity-detail-sidebar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    fireEvent.click(screen.getByTestId('entity-actions-edit'));
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('does not repeat the products of an order in «Relacionados»', () => {
    const lines = [{ productId: '01a29c48-9ffb-75ff-83d4-000000000001', productName: 'Taladro', qty: 2 }];
    const record = makeRecord({ data: { Name: 'Pedido 1', items: lines } });
    render(
      withPermissions(
        <EntityDetailLayout
          objectKey="Order"
          slug="orders"
          recordId="rec-1"
          record={record}
          fields={[makeField()]}
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
        />,
      ),
    );
    fireEvent.click(screen.getByTestId('entity-tab-related'));
    const panel = screen.getByTestId('entity-panel-related');
    expect(panel.textContent).not.toContain('Taladro');
    expect(panel.textContent).not.toContain('01a29c48');
    expect(panel.textContent).toContain('No hay registros relacionados para mostrar.');
  });

  it('shows empty lookup relationships on Relacionados, not Detalles', () => {
    const fields = [
      makeField({
        id: 'f-family',
        apiName: 'familyId',
        label: 'Categoría',
        kind: 'lookup',
        config: { objectApiName: 'Category' },
      }),
      makeField({
        id: 'f-customer',
        apiName: 'customerId',
        label: 'Cliente',
        kind: 'text',
      }),
      makeField({ id: 'f-sku', apiName: 'sku', label: 'SKU', kind: 'text' }),
    ];
    const record = makeRecord({ data: { Name: 'Taladro', sku: 'T-1' } });

    render(
      withPermissions(
        <EntityDetailLayout
          objectKey="Product"
          slug="products"
          recordId="rec-1"
          record={record}
          fields={fields}
          recordData={record.data}
          onFieldSaved={vi.fn()}
          canEdit
        />,
      ),
    );

    expect(screen.queryByTestId('inline-detail-familyId-trigger')).toBeNull();
    expect(screen.queryByTestId('inline-detail-customerId-trigger')).toBeNull();
    fireEvent.click(screen.getByTestId('entity-tab-related'));
    expect(screen.getByTestId('related-outbound-links')).toBeTruthy();
    expect(screen.getByText('Categoría')).toBeTruthy();
    expect(screen.getByText('Cliente')).toBeTruthy();
    expect(screen.getAllByText('Sin asignar').length).toBeGreaterThanOrEqual(2);
  });
});

describe('the fields of a record', () => {
  it.each([true, false])('have no line of help above them (touch: %s), and keep their pencil', (touch) => {
    cleanup();
    vi.stubGlobal('matchMedia', () => ({ matches: touch, addEventListener() {}, removeEventListener() {} }));
    const fields = [makeField({ id: 'f-notes', apiName: 'notes', label: 'Notas', kind: 'text', displayOrder: 1 })];
    const record = makeRecord({ data: { notes: 'Hola' } });
    render(
      withPermissions(
        <EntityDetailContent record={record} fields={fields} recordId="r" objectKey="Customer" recordData={record.data} onFieldSaved={vi.fn()} canEdit />,
        { grants: ['customers:read', 'customers:edit', 'customers.notes:read', 'customers.notes:edit'] },
      ),
    );
    expect(document.body.textContent).not.toMatch(/en un campo para editarlo|tecla E/);
    expect(screen.getByTestId('inline-detail-notes-trigger')).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
