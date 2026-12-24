// @vitest-environment jsdom
// sellium-records S16-S18 on screen: the record page and the form follow the schema's sections,
// money, dates and the cancellation reason read right, and lists do not grow default columns.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { defaultListFields, isMoneyCents } from '@/core/lib/registry/defaultListColumns';
import { standardKeyFields } from '@/core/lib/registry/recordLayouts';
import RelatedList from '../RelatedList';
import EntityDetailContent from '../EntityDetailContent';
import { EntityFormInner } from '../EntityForm';
import { PermissionProvider } from '../PermissionProvider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

type Section = { key: string; label: string; order: number };
const GENERAL: Section = { key: 'general', label: 'General', order: 0 };
const DELIVERY: Section = { key: 'entrega', label: 'Entrega', order: 70 };
const PAYMENT: Section = { key: 'pago', label: 'Pago', order: 80 };

let order = 0;
const field = (
  apiName: string,
  label: string,
  kind: FieldDefinition['kind'],
  extra: Partial<FieldDefinition> = {},
): FieldDefinition => ({
  id: apiName,
  objectId: 'o',
  apiName,
  label,
  kind,
  required: false,
  isUnique: false,
  defaultValue: null,
  config: {},
  isIndexed: false,
  isActive: true,
  displayOrder: ++order,
  version: 1,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const ORDER_FIELDS = [
  field('notes', 'Notas', 'text', { section: GENERAL, config: { maxLength: 1000 } }),
  field('paymentStatus', 'Estado del pago', 'picklist', {
    section: PAYMENT,
    config: { options: ['Pendiente', 'Pagado'] },
  }),
  field('deliveryDate', 'Fecha de entrega', 'date', { section: DELIVERY }),
  field('cancelReason', 'Motivo de cancelación', 'picklist', {
    section: GENERAL,
    systemFilled: 'byAction',
    config: { options: ['Falta de stock'] },
  }),
  field('warehouse', 'Depósito propio', 'text'),
];

const DATA = {
  Name: 'ORD-1',
  status: 'cancelado',
  notes: 'Tocar timbre',
  paymentStatus: 'Pendiente',
  deliveryDate: '2027-01-15',
  cancelReason: 'Falta de stock',
  warehouse: 'Norte',
};

function provide(ui: React.ReactElement, grants: string[]) {
  return renderWithQuery(
    <PermissionProvider
      value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'user', grants }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const grantsFor = (resource: string, fields: FieldDefinition[]) => [
  `${resource}:read`,
  `${resource}:create`,
  `${resource}:edit`,
  ...fields.map((f) => `${resource}.${f.apiName}:edit`),
];

const detail = (data: Record<string, unknown> = DATA) =>
  provide(
    <EntityDetailContent
      record={null}
      recordId="r1"
      objectKey="Order"
      fields={ORDER_FIELDS}
      recordData={data}
      onFieldSaved={() => {}}
      canEdit
    />,
    grantsFor('orders', ORDER_FIELDS),
  );

describe('the record page', () => {
  it('groups the fields by section, in order, General first with the fields without one', () => {
    detail();
    const groups = screen.getAllByTestId(/^entity-section-/);
    expect(groups.map((g) => g.dataset.testid)).toEqual([
      'entity-section-general',
      'entity-section-entrega',
      'entity-section-pago',
    ]);
    const labels = (at: number) => [...groups[at].querySelectorAll('dt')].map((d) => d.textContent);
    expect(labels(0)).toEqual(['Notas', 'Motivo de cancelación', 'Depósito propio']);
    expect(labels(1)).toEqual(['Fecha de entrega']);
    expect(within(groups[2]).getByRole('heading').textContent).toBe('Pago');
  });

  it('shows why an order was cancelled and does not let anyone type it', () => {
    detail();
    const reason = screen.getByTestId('inline-detail-cancelReason');
    expect(reason.textContent).toContain('Falta de stock');
    expect(within(reason).queryByRole('button')).toBeNull();
  });

  it.each(['borrador', 'entregado'])('says nothing of a cancellation in an order that is %s', (status) => {
    detail({ ...DATA, status, cancelReason: null, warehouse: '' });
    // Its only empty field left is the tenant's own.
    const toggle = screen.getByTestId('entity-detail-toggle-empty');
    expect(toggle.textContent).toBe('Mostrar campos vacíos (1)');
    fireEvent.click(toggle);
    expect(screen.queryByTestId('inline-detail-cancelReason')).toBeNull();
    expect(screen.getByTestId('inline-detail-warehouse')).toBeTruthy();
  });

  it('writes the day of a delivery as it was chosen, west of Greenwich too', () => {
    vi.stubEnv('TZ', 'America/Argentina/Buenos_Aires');
    detail();
    expect(screen.getByTestId('inline-detail-deliveryDate').textContent).toContain('15/1/2027');
  });

  it('writes the cost as money in the currency of the product', () => {
    const fields = [
      field('costCents', 'Costo', 'number', { section: GENERAL }),
      field('currency', 'Moneda', 'text'),
    ];
    provide(
      <EntityDetailContent
        record={null}
        recordId="r1"
        objectKey="Product"
        fields={fields}
        recordData={{ costCents: 125050, currency: 'USD' }}
        onFieldSaved={() => {}}
        canEdit={false}
      />,
      grantsFor('orders', fields),
    );
    expect(screen.getByTestId('inline-detail-costCents').textContent).toContain('US$ 1.250,50');
  });
});

describe('a `costCents` the tenant made', () => {
  const own = [field('costCents', 'Flete', 'number'), field('currency', 'Moneda', 'text')];

  it('is a number like any other on the record page and in the form', () => {
    provide(
      <EntityDetailContent
        record={null}
        recordId="r1"
        objectKey="Product"
        fields={own}
        recordData={{ costCents: 125050, currency: 'USD' }}
        onFieldSaved={() => {}}
        canEdit={false}
      />,
      grantsFor('orders', own),
    );
    const shown = screen.getByTestId('inline-detail-costCents').textContent;
    expect(shown).toContain('125.050');
    expect(shown).not.toContain('US$');
    cleanup();
    provide(
      <EntityFormInner objectKey="Order" mode="create" fields={own} record={null} />,
      grantsFor('orders', own),
    );
    expect(screen.getByLabelText('Flete').getAttribute('type')).toBe('number');
    expect(screen.queryByText(/en la moneda elegida/)).toBeNull();
  });

  it('stays a number in a related list, unlike the platform one', () => {
    const shown = (fields: FieldDefinition[]) => {
      const list = {
        definition: { key: 'k', childObjectApiName: 'Item__c', label: 'Ítems', singularLabel: 'Ítem', slug: 'items', foreignKeyFieldApiName: 'parentId', foreignKeyFieldLabel: 'P' },
        columns: [
          { apiName: 'Name', label: 'Nombre', kind: 'text' as const },
          { apiName: 'costCents', label: 'Costo', kind: 'number' as const },
        ],
        fields,
        items: [{ id: 'i1', data: { costCents: 125050, currency: 'USD' }, createdAt: '', updatedAt: '' }],
        total: 1,
      };
      provide(<RelatedList payload={list as never} parentRecordId="p1" />, grantsFor('orders', own));
      const text = screen.getByRole('table', { name: 'Ítems' }).textContent ?? '';
      cleanup();
      return text;
    };
    expect(shown([field('costCents', 'Costo', 'number', { section: GENERAL })])).toContain('1.250,50');
    expect(shown(own)).toContain('125.050');
  });

  it('does not hide the currency column as money of the platform would', () => {
    const named = [field('Name', 'Nombre', 'text'), ...own];
    expect(defaultListFields(named).map((f) => f.apiName)).toEqual(['Name', 'costCents', 'currency']);
    expect(standardKeyFields(named).map((f) => f.apiName)).toEqual(['costCents', 'currency']);
  });
});

describe('the form', () => {
  it('follows the order of the sections and never asks for the cancellation reason', () => {
    const { container } = provide(
      <EntityFormInner objectKey="Order" mode="create" fields={ORDER_FIELDS} record={null} />,
      grantsFor('orders', ORDER_FIELDS),
    );
    const labels = [...container.querySelectorAll('label[for^="field-"]')].map((l) =>
      l.textContent?.trim(),
    );
    expect(labels).toEqual(['Notas', 'Depósito propio', 'Fecha de entrega', 'Estado del pago']);
    expect(screen.queryByText('Motivo de cancelación')).toBeNull();
  });
});

describe('editing an old record', () => {
  const fields = [
    field('paymentStatus', 'Estado del pago', 'picklist', {
      defaultValue: 'Pendiente',
      config: { options: ['Pendiente'] },
    }),
  ];
  const sent = () => document.querySelector<HTMLInputElement>('input[name="paymentStatus"]')?.value;
  const record = { id: 'r1', objectId: 'o', data: {} } as unknown as RecordEnvelope;

  it('leaves empty what it never had, while a new one starts with the default', () => {
    const form = (mode: 'edit' | 'create') =>
      provide(
        <EntityFormInner
          objectKey="Order"
          mode={mode}
          recordId={mode === 'edit' ? 'r1' : undefined}
          fields={fields}
          record={mode === 'edit' ? record : null}
        />,
        grantsFor('orders', fields),
      );
    form('edit');
    expect(sent()).toBe('');
    cleanup();
    form('create');
    expect(sent()).toBe('Pendiente');
  });
});

describe('lists', () => {
  const standard = (apiName: string, kind: FieldDefinition['kind']) =>
    field(apiName, apiName, kind, { section: GENERAL });
  const names = (fields: FieldDefinition[]) => fields.map((f) => f.apiName);

  it('do not add the new standard fields to the default columns or header keys', () => {
    const fields = [
      standard('Name', 'text'),
      standard('email', 'text'),
      standard('phone', 'text'),
      standard('customerType', 'picklist'),
      standard('province', 'picklist'),
    ];
    expect(names(defaultListFields(fields))).toEqual(['Name', 'email', 'phone']);
    expect(names(standardKeyFields(fields))).toEqual(['email', 'phone']);
  });

  it('keep showing a field of the tenant that happens to share a name', () => {
    const own = [field('Name', 'Nombre', 'text'), field('brand', 'Marca propia', 'text')];
    expect(names(defaultListFields(own))).toEqual(['Name', 'brand']);
  });
});
