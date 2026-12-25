// @vitest-environment jsdom
// sellium-records S23: a related list searches, filters, orders and pages over all its records,
// in the server, each list on its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import RelatedList from '../RelatedList';
import { relatedPageAction } from '../RelatedList.actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../RelatedListCreateButton', () => ({ default: () => null }));
vi.mock('../RelatedList.actions', () => ({ relatedPageAction: vi.fn() }));
vi.mock('../FilterLookup.actions', () => ({ loadFilterLookupOptions: vi.fn(async () => ({})) }));

beforeEach(() => void vi.mocked(relatedPageAction).mockReset());
afterEach(() => window.history.replaceState(null, '', '/'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const field = (apiName: string, label: string, kind: FieldDefinition['kind'], config: unknown = {}) =>
  ({ id: apiName, apiName, label, kind, config, isActive: true, displayOrder: 1 }) as FieldDefinition;
const order = (id: string, data: Record<string, unknown> = {}): RecordEnvelope =>
  ({
    id,
    data: { Name: `ORD-${id}`, status: 'borrador', lineCount: 1, totals: [{ currency: 'ARS', totalCents: 500 }], ...data },
    createdAt: '2026-12-22T15:00:00.000Z',
    updatedAt: '',
  }) as unknown as RecordEnvelope;

const FIELDS = [
  field('Name', 'Nombre', 'text'),
  field('status', 'Estado', 'picklist', { options: ['borrador', 'confirmado'] }),
  field('customerId', 'Cliente', 'lookup', { objectApiName: 'Customer' }),
];

const payload = (over: Partial<RelatedListPayload> = {}): RelatedListPayload => ({
  definition: {
    key: 'Order:productId',
    childObjectApiName: 'Order',
    label: 'Pedidos',
    singularLabel: 'Pedido',
    slug: 'orders',
    foreignKeyFieldApiName: 'productId',
    foreignKeyFieldLabel: 'Producto',
    kind: 'by-lines',
  },
  columns: [
    { apiName: 'Name', label: 'Número', kind: 'text' },
    { apiName: 'status', label: 'Estado', kind: 'picklist' },
  ],
  fields: FIELDS,
  items: [order('1', { productQty: 3 })],
  total: 23,
  ...over,
});

const page = (items: RecordEnvelope[], total: number, nextCursor: string | null = null) => ({
  kind: 'ok' as const,
  items,
  total,
  nextCursor,
  lookupOptions: {},
});
const asked = () => vi.mocked(relatedPageAction).mock.lastCall?.[0];
const table = () => screen.getByRole('table', { name: 'Pedidos' });
const headers = () => within(table()).getAllByRole('columnheader').map((h) => h.textContent);
const header = (name: string) => within(table()).getByRole('columnheader', { name });

describe('a related list', () => {
  it('shows the columns of the object’s own list, with the units of the product first', () => {
    render(<RelatedList payload={payload()} parentRecordId="p1" />);
    expect(headers()).toEqual(['Número', 'Cantidad', 'Fecha', 'Productos', 'Total', 'Estado']);
    const row = within(table()).getAllByRole('row')[1];
    expect(row.textContent).toContain('3');
    expect(row.textContent).toContain('22/12/2026');
    expect(row.textContent).toContain('$ 5,00');
    expect(screen.getByRole('link', { name: 'Ver todos los Pedidos' }).getAttribute('href')).toBe(
      '/sellium/orders?productId=p1&sort=-createdAt&from=related',
    );
    expect(screen.getByRole('region', { name: 'Pedidos' }).textContent).toContain('(23)');
    expect(screen.queryByText(/Nuevo pedido/i)).toBeNull();
  });

  it('orders by every column in the server: ascending, descending, none', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue(page([order('2')], 23));
    render(<RelatedList payload={payload()} parentRecordId="p1" />);
    for (const [head, key] of [['Número', 'Name'], ['Cantidad', 'productQty'], ['Fecha', 'createdAt'], ['Productos', 'lineCount'], ['Total', 'total'], ['Estado', 'status']]) {
      const press = () => {
        const button = within(header(head)).getByRole('button');
        button.focus();
        fireEvent.click(button);
        expect(document.activeElement).toBe(button);
      };
      press();
      expect(asked()).toMatchObject({ childApiName: 'Order', foreignKey: 'productId', parentId: 'p1', query: { sort: key, page: 1 } });
      expect(header(head).getAttribute('aria-sort')).toBe('ascending');
      press();
      expect(asked()?.query.sort).toBe(`-${key}`);
      expect(header(head).getAttribute('aria-sort')).toBe('descending');
      const calls = vi.mocked(relatedPageAction).mock.calls.length;
      press();
      // Back to the list as it was: the page already has it.
      expect(vi.mocked(relatedPageAction).mock.calls.length).toBe(calls);
      expect(header(head).getAttribute('aria-sort')).toBe('none');
      expect(within(table()).getByRole('link', { name: 'ORD-1' })).toBeTruthy();
    }
  });

  it('pages, keeping order', async () => {
    vi.mocked(relatedPageAction).mockResolvedValueOnce(page([order('11')], 23));
    render(<RelatedList payload={payload()} parentRecordId="p1" />);
    expect(screen.getByText('Mostrando 1–10 de 23')).toBeTruthy();
    // Said disabled and doing nothing, yet focusable: the focus is not lost on the first page.
    expect(screen.getByRole('button', { name: 'Anterior' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(relatedPageAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(asked()?.query).toMatchObject({ page: 2 });
    expect(await screen.findByRole('link', { name: 'ORD-11' })).toBeTruthy();
    expect(screen.getByText('Mostrando 11–20 de 23')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
    expect(screen.getByRole('link', { name: 'ORD-1' })).toBeTruthy();
  });

  it('searches over all its records, pages the results by cursor and says when there are none', async () => {
    vi.mocked(relatedPageAction)
      .mockResolvedValueOnce(page([order('7')], 12, 'c2'))
      .mockResolvedValueOnce(page([order('8')], 12))
      .mockResolvedValueOnce(page([], 0));
    render(<RelatedList payload={payload()} parentRecordId="p1" />);
    const search = screen.getByRole('searchbox', { name: 'Buscar en Pedidos' });
    expect(search.getAttribute('data-search')).toBe('section');
    fireEvent.change(search, { target: { value: 'ORD' } });
    expect(await screen.findByRole('link', { name: 'ORD-7' })).toBeTruthy();
    expect(asked()?.query).toMatchObject({ q: 'ORD', page: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(asked()?.query).toMatchObject({ q: 'ORD', page: 2, cursor: 'c2' });
    expect(await screen.findByRole('link', { name: 'ORD-8' })).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nada' } });
    expect(await screen.findByText('No encontramos resultados')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar búsqueda y filtros' }));
    expect(screen.getByRole('link', { name: 'ORD-1' })).toBeTruthy();
  });

  it('filters by any field but the one that relates it, and each list keeps its own state', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue(page([order('9', { status: 'confirmado' })], 1));
    render(
      <>
        <RelatedList payload={payload()} parentRecordId="p1" />
        <RelatedList
          payload={payload({
            definition: { ...payload().definition, key: 'Order:customerId', kind: undefined, foreignKeyFieldApiName: 'customerId', label: 'Otros' },
          })}
          parentRecordId="p1"
        />
      </>,
    );
    const mine = within(screen.getByRole('region', { name: 'Pedidos' }));
    fireEvent.click(mine.getByRole('button', { name: 'Filtros' }));
    const panel = within(screen.getByRole('dialog', { name: 'Filtros' }));
    fireEvent.click(panel.getByRole('button', { name: 'Agregar condición' }));
    const fields = within(panel.getByRole('combobox', { name: /Campo de la condición/ }));
    expect(fields.getAllByRole('option').map((o) => o.textContent)).toContain('Cliente');
    fireEvent.change(panel.getByRole('combobox', { name: /Campo de la condición/ }), { target: { value: 'status' } });
    fireEvent.change(panel.getByRole('combobox', { name: 'Valor de Estado' }), { target: { value: 'confirmado' } });
    fireEvent.click(panel.getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(mine.getByRole('link', { name: 'ORD-9' })).toBeTruthy());
    expect(asked()?.query.filter).toEqual({ status: 'confirmado' });
    expect(mine.getByRole('button', { name: /Quitar Estado/ })).toBeTruthy();
    const other = within(screen.getByRole('region', { name: 'Otros' }));
    expect(other.getByRole('link', { name: 'ORD-1' })).toBeTruthy();
    expect(other.queryByRole('button', { name: /Quitar Estado/ })).toBeNull();
    // The other list is related by the client: that one it does not offer.
    fireEvent.click(other.getByRole('button', { name: 'Filtros' }));
    const again = within(screen.getByRole('dialog', { name: 'Filtros' }));
    fireEvent.click(again.getByRole('button', { name: 'Agregar condición' }));
    const offered = within(again.getByRole('combobox', { name: /Campo de la condición/ })).getAllByRole('option');
    expect(offered.map((o) => o.textContent)).not.toContain('Cliente');
  });

  it('says what failed, keeps what it showed and tries again', async () => {
    vi.mocked(relatedPageAction)
      .mockResolvedValueOnce({ kind: 'error', error: 'No se pudieron cargar estos registros.' })
      .mockResolvedValueOnce(page([order('5')], 23));
    render(<RelatedList payload={payload()} parentRecordId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar estos registros.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('link', { name: 'ORD-5' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
