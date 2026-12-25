// @vitest-environment jsdom
// sellium-records S23: a page past the end is one jump, and the focus is never lost on a control
// that goes away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import RelatedList from '../RelatedList';
import Pagination from '../Pagination';
import { relatedPageAction } from '../RelatedList.actions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={String(href)} {...rest} onClick={(e) => e.preventDefault()}>
      {children}
    </a>
  ),
}));
vi.mock('../RelatedListCreateButton', () => ({ default: () => null }));
vi.mock('../RelatedList.actions', () => ({ relatedPageAction: vi.fn() }));
vi.mock('../FilterLookup.actions', () => ({ loadFilterLookupOptions: vi.fn(async () => ({})) }));

const rows = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `p${from + i}`,
    data: { Name: `Silla ${from + i}` },
    createdAt: '',
    updatedAt: '',
  })) as unknown as RecordEnvelope[];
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
  fields: [{ id: 's', apiName: 'stock', label: 'Stock', kind: 'number', config: {}, isActive: true, displayOrder: 1 } as FieldDefinition],
  items: rows(1, 10),
  total: 23,
};

/** Twenty-three records, ten a page. */
beforeEach(() => {
  vi.mocked(relatedPageAction)
    .mockReset()
    .mockImplementation(async ({ query }) => ({
      kind: 'ok',
      items: rows((query.page - 1) * 10 + 1, Math.max(0, Math.min(10, 23 - (query.page - 1) * 10))),
      total: 23,
      nextCursor: null,
      lookupOptions: {},
    }));
});
afterEach(cleanup);

const open = (query: string) => {
  window.history.replaceState(null, '', `/sellium/categories/c1?${query}`);
  render(<RelatedList payload={payload} parentRecordId="c1" />);
};
const foot = () => screen.getByRole('navigation', { name: 'Páginas de Productos' }).textContent;
const pages = () => vi.mocked(relatedPageAction).mock.calls.map((c) => c[0].query.page);
const button = (name: string) => screen.getByRole('button', { name });

describe('a page past the end of a related list', () => {
  it('is one jump to the last page there is, with its count', async () => {
    open('r.Product.categoryId.page=500');
    await waitFor(() => expect(foot()).toContain('Mostrando 21–23 de 23'));
    expect(pages()).toEqual([500, 3]);
  });

  it.each(['0', 'abc', '-4'])('page=%s is the first one', (page) => {
    open(`r.Product.categoryId.page=${page}`);
    expect(foot()).toContain('Mostrando 1–10 de 23');
    expect(relatedPageAction).not.toHaveBeenCalled();
  });

  it('a page of a search without its cursor is the first one of the search', async () => {
    open('r.Product.categoryId.q=silla&r.Product.categoryId.page=40');
    await waitFor(() => expect(pages()).toEqual([1]));
  });
});

describe('the focus', () => {
  it('stays on «Siguiente» on the last page, which says it cannot go on', async () => {
    open('r.Product.categoryId.page=2');
    await waitFor(() => expect(foot()).toContain('11–20'));
    button('Siguiente').focus();
    fireEvent.click(button('Siguiente'));
    await waitFor(() => expect(foot()).toContain('21–23'));
    expect(document.activeElement).toBe(button('Siguiente'));
    expect(button('Siguiente').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('Siguiente'));
    expect(pages()).toEqual([2, 3]);
  });

  it('goes to the next chip, then to «Filtros», as chips are taken away', async () => {
    open('r.Product.categoryId.filter%5Bstock__gt%5D=1&r.Product.categoryId.filter%5Bstock__lt%5D=9');
    button('Quitar Stock > 1').focus();
    fireEvent.click(button('Quitar Stock > 1'));
    expect(document.activeElement).toBe(button('Quitar Stock < 9'));
    fireEvent.click(button('Quitar Stock < 9'));
    expect(document.activeElement).toBe(screen.getByTestId('filter-panel-trigger'));
  });

  it('of the main pager goes to the current page when a step runs out', () => {
    const at = (page: number, next: string | null) => (
      <Pagination apiName="Customer" mode="legacy" currentPage={page} totalPages={2} total={30} pageSize={20}
        itemCount={10} prevHref={page > 1 ? '?page=1' : null} nextHref={next} />
    );
    const view = render(at(1, '?page=2'));
    const next = screen.getByTestId('pagination-next');
    next.focus();
    fireEvent.click(next);
    view.rerender(at(2, null));
    expect(document.activeElement).toBe(
      within(screen.getByTestId('pagination-pages')).getByText('2'),
    );
  });
});
