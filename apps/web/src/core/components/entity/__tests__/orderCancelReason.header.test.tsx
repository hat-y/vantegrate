// @vitest-environment jsdom
// sellium-records S16: from the header of a draft order, cancelling asks the reason its schema
// describes and sends the one chosen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import EntityDetailHeader from '../EntityDetailHeader';
import { PermissionProvider } from '../PermissionProvider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (apiName: string, label: string, extra: Partial<FieldDefinition>) =>
  ({ id: apiName, apiName, label, kind: 'picklist', displayOrder: 1, ...extra }) as FieldDefinition;

const FIELDS = [
  field('status', 'Estado', { systemFilled: 'always', config: { options: ['borrador', 'cancelado'] } }),
  field('cancelReason', 'Motivo de cancelación', {
    systemFilled: 'byAction',
    editable: true,
    config: { options: ['Falta de stock', 'Otro'] },
  }),
];
const DATA = { Name: 'ORD-1', orderNumber: 'ORD-1', status: 'borrador', items: [], steps: ['confirm', 'cancel'] };

describe('cancelling from the header of an order', () => {
  it('asks the reason and sends the chosen one', async () => {
    const fetchMock = vi.fn(
      async (..._: [string, RequestInit?]) =>
        new Response(JSON.stringify({ id: 'o1', data: { status: 'borrador' }, items: [], steps: ['confirm', 'cancel'] })),
    );
    vi.stubGlobal('fetch', fetchMock);
    // Cancels without editing orders.
    const grants = ['orders:read', 'orders.status:read', 'orders.cancelReason:edit'];
    renderWithQuery(
      <PermissionProvider
        value={{ apiName: 'Order', canRead: true, canCreate: false, canEdit: false, canDelete: false, profile: 'user', grants }}
      >
        <ToastProvider>
          <EntityDetailHeader
            objectKey="Order"
            slug="orders"
            record={{ id: 'o1', objectId: 'o', data: DATA } as unknown as RecordEnvelope}
            fields={FIELDS}
          />
        </ToastProvider>
      </PermissionProvider>,
    );
    fireEvent.click(screen.getByTestId('order-action-cancel'));
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Cancelar pedido' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(within(dialog).getByLabelText('Motivo de cancelación (opcional)'), {
      target: { value: 'Falta de stock' },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]).toEqual([
      '/api/orders/o1/actions/cancel',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cancelReason: 'Falta de stock' }),
      },
    ]);
  });
});
