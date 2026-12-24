// @vitest-environment jsdom
// sellium-records S23: the counted columns filter too, «Ver todos» carries what is in use, and
// coming back finds the list, the tab and the place as they were.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import RelatedList from '../RelatedList';
import EntityDetailTabs from '../EntityDetailTabs';
import { relatedPageAction } from '../RelatedList.actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../RelatedListCreateButton', () => ({ default: () => null }));
vi.mock('../RelatedList.actions', () => ({ relatedPageAction: vi.fn() }));
vi.mock('../FilterLookup.actions', () => ({ loadFilterLookupOptions: vi.fn(async () => ({})) }));

const field = (apiName: string, label: string, kind: FieldDefinition['kind'], config: unknown = {}) =>
  ({ id: apiName, apiName, label, kind, config, isActive: true, displayOrder: 1 }) as FieldDefinition;
const order = (id: string): RecordEnvelope =>
  ({
    id,
    data: { Name: `ORD-${id}`, status: 'borrador', lineCount: 1, productQty: 2, createdDay: '2026-03-10', totals: [] },
    createdAt: '2026-03-11T01:00:00.000Z',
    updatedAt: '',
  }) as unknown as RecordEnvelope;
const payload: RelatedListPayload = {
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
  fields: [
    field('Name', 'Nombre', 'text'),
    field('status', 'Estado', 'picklist', { options: ['borrador', 'confirmado'] }),
  ],
  items: [order('1')],
  total: 23,
};
const found = (id: string) => ({
  kind: 'ok' as const,
  items: [order(id)],
  total: 23,
  nextCursor: 'c2',
  lookupOptions: {},
});
const asked = () => vi.mocked(relatedPageAction).mock.lastCall?.[0].query;
const address = () => new URLSearchParams(window.location.search);
const panel = () => within(screen.getByRole('dialog', { name: 'Filtros' }));

beforeEach(() => {
  vi.mocked(relatedPageAction).mockReset().mockResolvedValue(found('9'));
  window.history.replaceState(null, '', '/sellium/products/p1');
});
afterEach(cleanup);

/** Opens the panel and adds one condition. */
function add(fieldName: string, operator: string, value: string | [string, string]) {
  fireEvent.click(screen.getByRole('button', { name: /^Filtros/ }));
  fireEvent.click(panel().getByRole('button', { name: 'Agregar condición' }));
  const last = <T,>(all: T[]) => all[all.length - 1];
  fireEvent.change(last(panel().getAllByRole('combobox', { name: /Campo de la condición/ })), {
    target: { value: fieldName },
  });
  fireEvent.change(last(panel().getAllByRole('combobox', { name: /Operador de/ })), { target: { value: operator } });
  const row = within(last(panel().getAllByTestId(`filter-criterion-${fieldName}`)));
  const inputs = Array.isArray(value)
    ? [row.getByLabelText(/desde$/), row.getByLabelText(/hasta$/)]
    : [row.getByLabelText(/^Valor de/)];
  inputs.forEach((input, i) => fireEvent.change(input, { target: { value: ([] as string[]).concat(value)[i] } }));
  fireEvent.click(panel().getByRole('button', { name: 'Aplicar' }));
}

describe('the counted columns of a related list', () => {
  it('are offered to filter, with the operators of their kind', () => {
    render(<RelatedList payload={payload} parentRecordId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    fireEvent.click(panel().getByRole('button', { name: 'Agregar condición' }));
    const options = (name: RegExp) =>
      within(panel().getByRole('combobox', { name })).getAllByRole('option').map((o) => o.textContent);
    expect(options(/Campo de la condición/)).toEqual(['Número', 'Estado', 'Fecha', 'Productos', 'Total', 'Cantidad']);
    for (const [name, operators] of [
      ['createdAt', ['es el', 'es posterior a', 'es esa fecha o posterior', 'es anterior a', 'es esa fecha o anterior', 'está entre']],
      ['total', ['es igual a', 'es mayor que', 'es mayor o igual que', 'es menor que', 'es menor o igual que', 'está entre', 'es alguno de']],
    ] as const) {
      fireEvent.change(panel().getByRole('combobox', { name: /Campo de la condición/ }), { target: { value: name } });
      expect(options(/Operador de/)).toEqual(operators);
    }
    expect(panel().getByText(/mezclan monedas no tienen total/)).toBeTruthy();
  });

  it('sends money in cents and says it, and dates, as a person reads them', async () => {
    render(<RelatedList payload={payload} parentRecordId="p1" />);
    add('total', '__between', ['1000', '2500.5']);
    expect(asked()?.filter).toEqual({ total__between: '100000,250050' });
    expect(screen.getByRole('button', { name: 'Quitar Total entre 1.000,00 y 2.500,50' })).toBeTruthy();
    add('createdAt', '__gt', '2026-03-09');
    expect(asked()?.filter).toMatchObject({ createdAt__gt: '2026-03-09' });
    expect(screen.getByRole('button', { name: 'Quitar Fecha después de 09/03/2026' })).toBeTruthy();
    add('status', '__eq', 'confirmado');
    expect(screen.getByRole('button', { name: 'Quitar Estado = Confirmado' })).toBeTruthy();
    // Opened again, the panel shows pesos, not cents.
    fireEvent.click(screen.getByRole('button', { name: /^Filtros/ }));
    expect((panel().getByLabelText('Total desde') as HTMLInputElement).value).toBe('1000');
  });

  it('writes the day the server says the order is of', () => {
    render(<RelatedList payload={payload} parentRecordId="p1" />);
    expect(within(screen.getByRole('table', { name: 'Pedidos' })).getByText('10/03/2026')).toBeTruthy();
  });
});

describe('«Ver todos»', () => {
  it('carries the relation, the search, the filters and the order in use', async () => {
    render(<RelatedList payload={payload} parentRecordId="p1" />);
    const link = () => new URL(screen.getByRole('link', { name: 'Ver todos los Pedidos' }).getAttribute('href')!, 'http://x');
    expect([...link().searchParams]).toEqual([['productId', 'p1'], ['sort', '-createdAt'], ['from', 'related']]);
    add('lineCount', '__gte', '2');
    fireEvent.click(within(screen.getByRole('columnheader', { name: 'Total' })).getByRole('button'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ORD' } });
    await waitFor(() => expect(link().searchParams.get('q')).toBe('ORD'));
    expect(Object.fromEntries(link().searchParams)).toEqual({
      productId: 'p1',
      q: 'ORD',
      'filter[lineCount__gte]': '2',
      sort: 'total',
      from: 'related',
    });
  });
});

describe('coming back', () => {
  it('finds search, filters, order and page as they were; a fresh visit starts clean', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue(found('9'));
    const first = render(<RelatedList payload={payload} parentRecordId="p1" />);
    add('lineCount', '__gte', '2');
    fireEvent.click(within(screen.getByRole('columnheader', { name: 'Total' })).getByRole('button'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ORD' } });
    await waitFor(() => expect(asked()?.q).toBe('ORD'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Siguiente' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(asked()?.page).toBe(2));
    const stored = () => ['q', 'filter[lineCount__gte]', 'sort', 'page'].map((n) => address().get(`r.Order.productId.${n}`));
    const left = stored();
    const sent = asked();
    first.unmount();
    vi.mocked(relatedPageAction).mockClear();

    render(<RelatedList payload={payload} parentRecordId="p1" />);
    await waitFor(() => expect(asked()).toEqual(sent));
    expect(stored()).toEqual(left);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('ORD');
    expect(screen.getByRole('button', { name: 'Quitar Productos ≥ 2' })).toBeTruthy();
    expect((await screen.findByRole('columnheader', { name: 'Total' })).getAttribute('aria-sort')).toBe('ascending');
    cleanup();

    window.history.replaceState(null, '', '/sellium/products/p1');
    vi.mocked(relatedPageAction).mockClear();
    render(<RelatedList payload={payload} parentRecordId="p1" />);
    expect(relatedPageAction).not.toHaveBeenCalled();
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('keeps each list apart and leaves nothing once it is as it started', () => {
    const other = { ...payload, definition: { ...payload.definition, key: 'Order:customerId', label: 'Otros' } };
    render(
      <>
        <RelatedList payload={payload} parentRecordId="p1" />
        <RelatedList payload={other} parentRecordId="p1" />
      </>,
    );
    const total = () => within(screen.getByRole('table', { name: 'Pedidos' })).getByRole('columnheader', { name: 'Total' });
    fireEvent.click(within(total()).getByRole('button'));
    expect([...address().keys()]).toEqual(['r.Order.productId.sort']);
    fireEvent.click(within(total()).getByRole('button'));
    fireEvent.click(within(total()).getByRole('button'));
    expect(window.location.search).toBe('');
  });

  it('finds the tab it left', () => {
    const tabs = () => <EntityDetailTabs details={<p>campos</p>} parentRecordId="p1" relatedLists={[]} />;
    const first = render(tabs());
    fireEvent.click(screen.getByRole('tab', { name: 'Relacionados' }));
    first.unmount();
    render(tabs());
    expect(screen.getByRole('tab', { name: 'Relacionados' }).getAttribute('aria-selected')).toBe('true');
    cleanup();
    window.history.replaceState(null, '', '/sellium/products/p1');
    render(tabs());
    expect(screen.getByRole('tab', { name: 'Detalles' }).getAttribute('aria-selected')).toBe('true');
  });

  it('goes back to the place of the page once the list is there again', async () => {
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 5000 });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 640 });
    const { default: useKeptScroll } = await import('@/core/lib/useKeptScroll');
    function Page() {
      useKeptScroll();
      return <a href="#x">ORD-1</a>;
    }
    const first = render(<Page />);
    fireEvent.click(screen.getByRole('link'));
    first.unmount();
    expect(scrollTo).not.toHaveBeenCalled();
    render(<Page />);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 640));
    cleanup();
    scrollTo.mockClear();
    window.history.replaceState(null, '', '/sellium/products/p1');
    render(<Page />);
    await new Promise((done) => setTimeout(done, 120));
    expect(scrollTo).not.toHaveBeenCalled();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    delete (document.documentElement as unknown as Record<string, unknown>).scrollHeight;
    vi.unstubAllGlobals();
  });
});
