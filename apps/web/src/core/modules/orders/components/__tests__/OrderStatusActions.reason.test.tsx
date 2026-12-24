// @vitest-environment jsdom
// sellium-records S16: the cancel question asks why, with the options the schema says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FieldDefinition } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import OrderStatusActions from '../OrderStatusActions';

const ID = '0192f0aa-0000-7000-8000-000000000001';
const fetchMock = vi.fn();
const REASON = {
  apiName: 'cancelReason',
  label: 'Motivo de cancelación',
  kind: 'picklist',
  config: { options: ['Falta de stock', 'Otro'] },
  editable: true,
} as FieldDefinition;

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ id: ID, data: { status: 'borrador' }, items: [], steps: ['confirm', 'cancel'] })),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ask(reasonField: FieldDefinition | undefined) {
  render(
    <OrderStatusActions
      orderId={ID}
      status="borrador"
      steps={['confirm', 'cancel']}
      reasonField={reasonField}
    />,
  );
  fireEvent.click(screen.getByTestId('order-action-cancel'));
  const dialog = screen.getByRole('dialog');
  const confirm = within(dialog).getByRole('button', { name: 'Cancelar pedido' });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  return { dialog, confirm };
}

const sent = () => fetchMock.mock.calls[1];

describe('the cancel question', () => {
  it('asks the reason as a choice and sends it', async () => {
    const { dialog, confirm } = await ask(REASON);
    const select = within(dialog).getByLabelText('Motivo de cancelación (opcional)');
    expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Elegir',
      'Falta de stock',
      'Otro',
    ]);
    fireEvent.change(select, { target: { value: 'Otro' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent()[1]).toEqual({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cancelReason: 'Otro' }),
    });
  });

  it('cancels without a body when no reason is chosen', async () => {
    const { confirm } = await ask(REASON);
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sent()[1]).toEqual({ method: 'POST' });
  });

  it.each([undefined, { ...REASON, editable: false }])(
    'does not ask a person who cannot write it (%#)',
    async (reasonField) => {
      const { dialog } = await ask(reasonField);
      expect(within(dialog).queryByRole('combobox')).toBeNull();
    },
  );
});
