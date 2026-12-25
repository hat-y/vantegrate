// @vitest-environment jsdom
// sellium-records X8-X10: the header's next step on a product, the link of a key field on a phone
// and a price written the same in the header and in «Detalles».
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import EntityDetailView from '../EntityDetailView';
import { PermissionProvider } from '../PermissionProvider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/modules/stock/actions', () => ({
  stockMovementsAction: async () => ({ kind: 'ok', items: [], nextCursor: null }),
  adjustStockAction: vi.fn(),
}));
afterEach(cleanup);

const field = (apiName: string, label: string, kind: FieldDefinition['kind'], config: unknown = null) =>
  ({
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind,
    required: false,
    isUnique: false,
    defaultValue: null,
    config,
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '',
    updatedAt: '',
  }) as FieldDefinition;

const record = (data: Record<string, unknown>): RecordEnvelope => ({
  id: 'r1',
  objectId: 'o',
  data,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  createdBy: 'u',
  lastModifiedBy: 'u',
});

const PRODUCT_FIELDS = [field('priceCents', 'Precio', 'number'), field('currency', 'Moneda', 'text'), field('stock', 'Stock', 'number')];
const PRODUCT_GRANTS = [
  'products:read',
  'products:edit',
  'products.priceCents:edit',
  'products.currency:read',
  'products.stock:edit',
  'tool.sellium-stock-adjust:execute',
];

function show(objectKey: string, data: Record<string, unknown>, fields: FieldDefinition[], grants: string[], extra = {}) {
  return renderWithQuery(
    <PermissionProvider
      value={{
        apiName: objectKey,
        canRead: true,
        canCreate: false,
        canEdit: grants.some((g) => g.endsWith('s:edit')),
        canDelete: false,
        profile: 'user',
        grants,
      }}
    >
      <ToastProvider>
        <EntityDetailView objectKey={objectKey} slug="x" recordId="r1" record={record(data)} fields={fields} {...extra} />
      </ToastProvider>
    </PermissionProvider>,
  );
}

const product = (grants: string[], data: Record<string, unknown> = {}) =>
  show('Product', { Name: 'Amoladora', priceCents: 9990000, currency: 'ARS', stock: 3, ...data }, PRODUCT_FIELDS, grants);
const variant = (name: string) => screen.queryByRole('button', { name })?.getAttribute('data-variant');

describe('X8: the header of a product', () => {
  it('has «Ajustar stock» as the next step and «Editar» beside it', () => {
    product(PRODUCT_GRANTS);
    expect(variant('Ajustar stock')).toBe('primary');
    expect(variant('Editar')).toBe('secondary');
  });

  it.each(['tool.sellium-stock-adjust:execute', 'products.stock:edit', 'products:edit'])(
    'has no «Ajustar stock» without %s',
    (without) => {
      product(PRODUCT_GRANTS.filter((g) => g !== without));
      expect(screen.queryByRole('button', { name: 'Ajustar stock' })).toBeNull();
      if (without !== 'products:edit') expect(variant('Editar')).toBe('primary');
    },
  );
});

describe('X9: the link of a key field', () => {
  it('sits on the line of the values beside it and keeps 44 px to touch', () => {
    show(
      'Order',
      { Name: 'ORD-2026-001', status: 'borrador', customerId: 'c1', items: [] },
      [field('customerId', 'Cliente', 'lookup', { objectApiName: 'Customer' })],
      ['orders:read', 'orders.customerId:read'],
      { lookupOptions: { customerId: [{ value: 'c1', label: 'Lucía Gómez' }] } },
    );
    const link = within(screen.getByTestId('record-keys')).getByRole('link', { name: 'Lucía Gómez' });
    // A 20 px line plus 12 px above and below, outside the flow: the text does not move.
    expect(link.className).toContain('relative');
    expect(link.className).toContain('before:absolute');
    expect(link.className).toContain('before:-inset-y-3');
    expect(link.className).not.toMatch(/min-h-11|items-center/);
  });
});

describe('X10: the price of a product', () => {
  const written = () =>
    within(screen.getByTestId('entity-detail-content')).getByTestId('inline-detail-priceCents').textContent;

  it('says its currency in «Detalles» as in the header', () => {
    product(PRODUCT_GRANTS, { currency: 'USD' });
    expect(within(screen.getByTestId('record-keys')).getByText('US$ 99.900,00')).toBeTruthy();
    expect(written()).toContain('US$ 99.900,00');
  });

  it('says no currency in either without read on it', () => {
    product(PRODUCT_GRANTS.filter((g) => g !== 'products.currency:read'));
    expect(within(screen.getByTestId('record-keys')).getByText('99.900,00')).toBeTruthy();
    expect(written()).toContain('99.900,00');
    expect(written()).not.toContain('$');
  });
});
