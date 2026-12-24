// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import AdjustStock from '../components/AdjustStock';
import StockMovements from '../components/StockMovements';
import { adjustStockAction, stockMovementsAction } from '../actions';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../actions', () => ({ adjustStockAction: vi.fn(), stockMovementsAction: vi.fn() }));

const GRANTS = [
  'products:read',
  'products:edit',
  'products.stock:edit',
  'tool.sellium-stock-adjust:execute',
];

function renderWith(ui: React.ReactElement, grants: string[] = GRANTS) {
  return render(
    <PermissionProvider
      value={{
        apiName: 'Product',
        canRead: true,
        canCreate: false,
        canEdit: grants.includes('products:edit'),
        canDelete: false,
        profile: 'user',
        grants,
      }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const movement = (over: Record<string, unknown>) => ({
  id: 'm1',
  reason: 'count',
  change: -2,
  quantity: 25,
  actorName: 'Bravik Admin',
  createdAt: '2026-12-12T12:10:00.000Z',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => window.history.replaceState(null, '', '/'));
afterEach(cleanup);

describe('«Ajustar stock»', () => {
  it('is offered only with its grant, editing products and the field', () => {
    for (const missing of ['tool.sellium-stock-adjust:execute', 'products:edit', 'products.stock:edit']) {
      const { unmount } = renderWith(
        <AdjustStock recordId="p1" stock={20} />,
        GRANTS.filter((g) => g !== missing),
      );
      expect(screen.queryByRole('button', { name: 'Ajustar stock' })).toBeNull();
      unmount();
    }
  });

  it('shows the number there will be before saving and sends reason, quantity and note', async () => {
    vi.mocked(adjustStockAction).mockResolvedValue({ kind: 'ok', quantity: 100 });
    renderWith(<AdjustStock recordId="p1" stock={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ajustar stock' }));
    const dialog = screen.getByRole('dialog', { name: 'Ajustar stock' });
    const reason = within(dialog).getByLabelText('Motivo');
    expect(within(reason).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Conté y hay otra cantidad',
      'Entró mercadería',
      'Rotura o pérdida',
    ]);
    const save = within(dialog).getByRole('button', { name: 'Guardar ajuste' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    const quantity = within(dialog).getByLabelText('Cantidad');
    fireEvent.change(quantity, { target: { value: '100' } });
    expect(dialog.textContent).toContain('Va a quedar en 100 disponibles.');
    fireEvent.change(reason, { target: { value: 'received' } });
    expect(dialog.textContent).toContain('Va a quedar en 120 disponibles.');
    fireEvent.change(reason, { target: { value: 'lost' } });
    expect(dialog.textContent).toContain('No podés sacar más de lo que hay (20).');
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(quantity, { target: { value: '1.5' } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(quantity, { target: { value: '3' } });
    expect(dialog.textContent).toContain('Va a quedar en 17 disponibles.');
    fireEvent.change(within(dialog).getByLabelText('Nota (opcional)'), { target: { value: 'Se mojó' } });
    fireEvent.click(save);
    expect(adjustStockAction).toHaveBeenCalledWith('p1', {
      reason: 'lost',
      quantity: 3,
      note: 'Se mojó',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason it was refused', async () => {
    vi.mocked(adjustStockAction).mockResolvedValue({ kind: 'error', error: 'Solo hay 2 disponibles.' });
    renderWith(<AdjustStock recordId="p1" stock={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ajustar stock' }));
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar ajuste' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Solo hay 2 disponibles.');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('«Movimientos de stock»', () => {
  it('says what happened, who, when, the change and what was left, page by page', async () => {
    vi.mocked(stockMovementsAction)
      .mockResolvedValueOnce({
        kind: 'ok',
        items: [
          movement({ id: 'm3', reason: 'confirm', change: -5, quantity: 20, orderId: 'o1', orderNumber: 'ORD-2026-005' }),
          movement({ id: 'm2', note: 'Góndola 3' }),
        ],
        nextCursor: 'm2', timeZone: 'America/Argentina/Buenos_Aires',
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        items: [movement({ id: 'm1', reason: 'seed', change: 27, quantity: 27 })],
        nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires',
      });
    renderWith(<StockMovements recordId="p1" />);
    expect(await screen.findByRole('heading', { name: 'Movimientos de stock' })).toBeTruthy();
    const order = await screen.findByRole('link', { name: 'ORD-2026-005' });
    expect(order.getAttribute('href')).toBe('/sellium/orders/o1');
    const table = screen.getByRole('table', { name: 'Movimientos de stock' });
    const [, confirmed, counted] = within(table).getAllByRole('row');
    expect(confirmed.textContent).toContain('Pedido confirmado');
    expect(confirmed.textContent).toContain('Bravik Admin');
    expect(confirmed.textContent).toContain('−5');
    expect(confirmed.textContent).toContain('20');
    expect(counted.textContent).toContain('Ajuste por conteo');
    expect(counted.textContent).toContain('Góndola 3');
    expect(counted.textContent).toContain('12/12/2026, 09:10');
    fireEvent.click(screen.getByRole('button', { name: 'Ver anteriores' }));
    expect(stockMovementsAction).toHaveBeenLastCalledWith('p1', 'm2');
    expect(await screen.findByText('Stock inicial')).toBeTruthy();
    expect(table.textContent).toContain('+27');
    expect(screen.queryByRole('button', { name: 'Ver anteriores' })).toBeNull();
    expect(screen.getByText('3 movimientos')).toBeTruthy();
  });

  it('names no order the person cannot read', async () => {
    vi.mocked(stockMovementsAction).mockResolvedValue({
      kind: 'ok',
      items: [movement({ reason: 'confirm' })],
      nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires',
    });
    renderWith(<StockMovements recordId="p1" />);
    expect(await screen.findByText('Pedido confirmado')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('offers to retry a load that failed and is absent without the field', async () => {
    vi.mocked(stockMovementsAction)
      .mockResolvedValueOnce({ kind: 'error', error: 'No se pudieron cargar los movimientos.' })
      .mockResolvedValueOnce({ kind: 'ok', items: [], nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires' });
    const { unmount } = renderWith(<StockMovements recordId="p1" />);
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar los movimientos.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Todavía no hay movimientos.')).toBeTruthy();
    unmount();
    renderWith(<StockMovements recordId="p1" />, ['products:read']);
    expect(screen.queryByRole('heading', { name: 'Movimientos de stock' })).toBeNull();
  });

  it('orders by each column and filters by reason and date in the server, keeping the rows meanwhile', async () => {
    vi.mocked(stockMovementsAction).mockResolvedValue({
      kind: 'ok',
      items: [movement({ reason: 'confirm' })],
      nextCursor: 'm1', timeZone: 'America/Argentina/Buenos_Aires',
    });
    renderWith(<StockMovements recordId="p1" />);
    const table = await screen.findByRole('table', { name: 'Movimientos de stock' });
    const header = (name: string) => within(table).getByRole('columnheader', { name });
    const sort = (name: string) => fireEvent.click(within(header(name)).getByRole('button'));
    const last = () => vi.mocked(stockMovementsAction).mock.lastCall;
    for (const [head, key] of [['Qué pasó', 'what'], ['Fecha', 'when'], ['Cambio', 'change'], ['Quedó', 'left']]) {
      sort(head);
      expect(last()).toEqual(['p1', undefined, { sort: key }]);
      expect(header(head).getAttribute('aria-sort')).toBe('ascending');
      sort(head);
      expect(last()).toEqual(['p1', undefined, { sort: `-${key}` }]);
      expect(header(head).getAttribute('aria-sort')).toBe('descending');
      sort(head);
      expect(header(head).getAttribute('aria-sort')).toBe('none');
      expect(screen.getByRole('table', { name: 'Movimientos de stock' })).toBe(table);
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ver anteriores' })).toHaveProperty('disabled', false));
    sort('Cambio');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ver más' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(last()).toEqual(['p1', 'm1', { sort: 'change' }]);
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'received' } });
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-31' } });
    expect(last()).toEqual(['p1', undefined, { sort: 'change', reason: 'received', from: '2026-12-01', to: '2026-12-31' }]);
    vi.mocked(stockMovementsAction).mockResolvedValue({ kind: 'ok', items: [], nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires' });
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'lost' } });
    expect(await screen.findByText('No encontramos movimientos con esos filtros.')).toBeTruthy();
    vi.mocked(stockMovementsAction).mockResolvedValue({ kind: 'ok', items: [movement({})], nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires' });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar filtros' }));
    expect(last()).toEqual(['p1', undefined, { sort: 'change' }]);
    expect(await screen.findByRole('table', { name: 'Movimientos de stock' })).toBeTruthy();
  });
});

describe('the focus in «Movimientos de stock»', () => {
  it('goes to the count after the last page, and to the reason after «Quitar filtros»', async () => {
    vi.mocked(stockMovementsAction)
      .mockResolvedValueOnce({ kind: 'ok', items: [movement({})] as never, nextCursor: 'c', timeZone: 'America/Argentina/Buenos_Aires' })
      .mockResolvedValueOnce({ kind: 'ok', items: [movement({ id: 'm2' })] as never, nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires' })
      .mockResolvedValue({ kind: 'ok', items: [movement({})] as never, nextCursor: undefined, timeZone: 'America/Argentina/Buenos_Aires' });
    renderWith(<StockMovements recordId="p1" />);
    const more = await screen.findByRole('button', { name: 'Ver anteriores' });
    more.focus();
    fireEvent.click(more);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('2 movimientos'));
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'lost' } });
    const clear = await screen.findByRole('button', { name: 'Quitar filtros' });
    clear.focus();
    fireEvent.click(clear);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Motivo')));
  });
});

describe('the times of «Movimientos de stock»', () => {
  it('are of the tenant zone, the one the days are filtered by', async () => {
    vi.mocked(stockMovementsAction).mockResolvedValue({
      kind: 'ok',
      items: [movement({})] as never,
      nextCursor: undefined,
      timeZone: 'Pacific/Auckland',
    });
    renderWith(<StockMovements recordId="p1" />);
    // 12:10 UTC of the 12th is already the 13th there.
    expect(await screen.findByText(/13\/12\/2026.*01:10/)).toBeTruthy();
  });
});
