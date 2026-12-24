// @vitest-environment jsdom
// sellium-records S23: a related list that cannot answer never shows the rows of another question.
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

const field = (apiName: string, label: string, kind: FieldDefinition['kind']) =>
  ({ id: apiName, apiName, label, kind, config: {}, isActive: true, displayOrder: 1 }) as FieldDefinition;
const payload: RelatedListPayload = {
  definition: {
    key: 'Product:categoryId',
    childObjectApiName: 'Product',
    label: 'Productos',
    singularLabel: 'Producto',
    slug: 'products',
    foreignKeyFieldApiName: 'categoryId',
    foreignKeyFieldLabel: 'Categoría',
  },
  columns: [{ apiName: 'Name', label: 'Nombre', kind: 'text' }],
  fields: [field('Name', 'Nombre', 'text'), field('stock', 'Stock', 'number')],
  items: [{ id: 'p1', data: { Name: 'Silla' }, createdAt: '', updatedAt: '' } as unknown as RecordEnvelope],
  total: 1,
};

const open = (query: string) => {
  window.history.replaceState(null, '', `/sellium/categories/c1?${query}`);
  render(<RelatedList payload={payload} parentRecordId="c1" />);
};
const section = () => within(screen.getByTestId('related-list'));
const asked = () => vi.mocked(relatedPageAction).mock.lastCall![0].query;

// In braces: a hook that returns the mock hands vitest a cleanup that calls it.
beforeEach(() => {
  vi.mocked(relatedPageAction).mockReset();
});
afterEach(cleanup);

describe('a related list that cannot answer', () => {
  it('shows no rows while it asks for a filter kept in the address', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue({ kind: 'ok', items: [], total: 0, nextCursor: null, lookupOptions: {} });
    open('r.Product.categoryId.filter%5Bstock__gt%5D=3');
    expect(screen.getByRole('status').textContent).toBe('Cargando…');
    expect(section().queryByText('Silla')).toBeNull();
    await waitFor(() => expect(section().getByText('No encontramos resultados')).toBeTruthy());
  });

  it('a wrong condition: said in words, taken away by its button, and no «Reintentar»', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue({ kind: 'error', error: 'No se pudo aplicar el filtro', refused: 'filter' });
    open('r.Product.categoryId.filter%5BpriceCents__gt%5D=3&r.Product.categoryId.filter%5Bstock__gt%5D=1');
    await waitFor(() => expect(section().getByRole('alert')).toBeTruthy());
    expect(section().queryByText('Silla')).toBeNull();
    expect(section().getByRole('button', { name: 'Quitar Condición sobre un campo que no existe o no podés ver' })).toBeTruthy();
    expect(screen.getByTestId('related-list').textContent).not.toMatch(/priceCents|__gt| gt /);
    expect(section().queryByRole('button', { name: 'Reintentar' })).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Quitar la condición' }));
    await waitFor(() => expect(asked().filter).toEqual({ stock__gt: '1' }));
  });

  it('an order it cannot follow: it is taken away', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue({ kind: 'error', error: 'No se pudo ordenar por esa columna', refused: 'sort' });
    open('r.Product.categoryId.sort=nope');
    await waitFor(() => expect(section().getByRole('button', { name: 'Quitar el orden' })).toBeTruthy());
    expect(section().queryByText('Silla')).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Quitar el orden' }));
    expect(section().getByText('Silla')).toBeTruthy();
  });

  it('a failure that may pass: «Reintentar», and still no rows of before', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue({ kind: 'error', error: 'No se pudieron cargar estos registros.' });
    open('r.Product.categoryId.q=mesa');
    await waitFor(() => expect(section().getByRole('button', { name: 'Reintentar' })).toBeTruthy());
    expect(section().queryByText('Silla')).toBeNull();
    fireEvent.click(section().getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(relatedPageAction).toHaveBeenCalledTimes(2));
  });
});

describe('«Ver todos»', () => {
  it('goes to the list the child has, and is not offered without one', () => {
    window.history.replaceState(null, '', '/sellium/categories/c1');
    const view = render(<RelatedList payload={{ ...payload, listHref: '/campo/visitas' }} parentRecordId="c1" />);
    expect(screen.getByTestId('related-list-view-all').getAttribute('href')).toBe(
      '/campo/visitas?filter%5BcategoryId%5D=c1&sort=-createdAt&from=related',
    );
    view.rerender(<RelatedList payload={{ ...payload, listHref: null }} parentRecordId="c1" />);
    expect(screen.queryByTestId('related-list-view-all')).toBeNull();
  });
});

describe('the number of an order in a related list', () => {
  it('is written as in the main list', () => {
    window.history.replaceState(null, '', '/sellium/customers/c1');
    render(
      <RelatedList
        payload={{
          ...payload,
          definition: { ...payload.definition, key: 'Order:customerId', childObjectApiName: 'Order', slug: 'orders' },
          items: [{ id: 'o1', data: { Name: 'ORD-2026-001' } } as unknown as RecordEnvelope],
        }}
        parentRecordId="c1"
      />,
    );
    expect(screen.getByRole('link', { name: 'ORD-2026-001' }).className).toContain('font-mono');
  });
});
