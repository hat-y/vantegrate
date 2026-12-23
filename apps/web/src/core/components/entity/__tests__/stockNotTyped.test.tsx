// @vitest-environment jsdom
/** The stock of an existing product is changed with «Ajustar stock», never typed (S2). */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { EntityFormInner } from '../EntityForm';
import EntityDetailContent from '../EntityDetailContent';
import { ToastProvider } from '@/core/components/ui/Toast';
import { PermissionProvider } from '../PermissionProvider';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const field = (apiName: string, label: string, displayOrder: number, extra: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName,
    apiName,
    label,
    kind: 'number',
    required: false,
    displayOrder,
    config: {},
    ...extra,
  }) as unknown as FieldDefinition;

const FIELDS = [field('stock', 'Stock', 1, { systemFilled: 'afterCreate' }), field('minStock', 'Stock mínimo', 2)];
const RECORD = {
  id: 'p1',
  data: { stock: 20, minStock: 6 },
} as unknown as RecordEnvelope;

function withGrants(ui: React.ReactElement) {
  const grants = [
    'products:read',
    'products:edit',
    'products:create',
    'products.stock:edit',
    'products.minStock:edit',
  ];
  return render(
    <PermissionProvider
      value={{
        apiName: 'Product',
        canRead: true,
        canCreate: true,
        canEdit: true,
        canDelete: false,
        profile: 'admin',
        grants,
      }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const sent = (name: string) => document.querySelector(`input[type="hidden"][name="${name}"]`);

afterEach(cleanup);

describe('stock of a product', () => {
  it('is not sent by the edit form, while its neighbours are', () => {
    withGrants(
      <EntityFormInner objectKey="Product" slug="products" mode="edit" recordId="p1" record={RECORD} fields={FIELDS} />,
    );
    expect(sent('minStock')).not.toBeNull();
    expect(sent('stock')).toBeNull();
    expect(screen.getByLabelText('Stock mínimo')).toBeTruthy();
    expect(screen.queryByRole('spinbutton', { name: 'Stock' })).toBeNull();
  });

  it('is typed once, when the product is new', () => {
    withGrants(
      <EntityFormInner objectKey="Product" slug="products" mode="create" record={null} fields={FIELDS} />,
    );
    expect(sent('stock')).not.toBeNull();
  });

  it('is read only among the details', () => {
    withGrants(
      <EntityDetailContent
        record={RECORD}
        fields={FIELDS}
        recordId="p1"
        objectKey="Product"
        recordData={RECORD.data}
        onFieldSaved={() => {}}
        canEdit
      />,
    );
    expect(screen.getByTestId('inline-detail-stock-trigger').getAttribute('role')).not.toBe('button');
    expect(screen.getByTestId('inline-detail-minStock-trigger').getAttribute('role')).toBe('button');
  });
});
