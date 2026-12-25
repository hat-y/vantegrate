// @vitest-environment jsdom
// sellium-records T15: a page typed in the address of a record, without the cursors a search pages
// by, ends on the last page there is; never rows of another page under that address.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import type { RecordEnvelope } from '@/core/types/customObjects';
import RelatedList from '../RelatedList';
import { relatedPageAction } from '../RelatedList.actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../RelatedListCreateButton', () => ({ default: () => null }));
vi.mock('../RelatedList.actions', () => ({ relatedPageAction: vi.fn() }));
vi.mock('../FilterLookup.actions', () => ({ loadFilterLookupOptions: vi.fn(async () => ({})) }));

const row = (name: string) =>
  ({ id: `id-${name}`, data: { Name: name }, createdAt: '2026-03-11T01:00:00.000Z', updatedAt: '' }) as unknown as RecordEnvelope;
const payload: RelatedListPayload = {
  definition: {
    key: 'Order:customerId',
    childObjectApiName: 'Thing',
    label: 'Cosas',
    singularLabel: 'Cosa',
    slug: 'things',
    foreignKeyFieldApiName: 'customerId',
    foreignKeyFieldLabel: 'Cliente',
  },
  columns: [{ apiName: 'Name', label: 'Nombre', kind: 'text' }],
  fields: [],
  items: [row('PRIMERA')],
  total: 15,
};
const answer = (name: string | null, nextCursor: string | null) => ({
  kind: 'ok' as const,
  items: name ? [row(name)] : [],
  total: name ? 15 : 0,
  nextCursor,
  lookupOptions: {},
});
const PATH = '/sellium/customers/c1';
const at = (query: string) => window.history.replaceState(null, '', `${PATH}?${query}`);
const address = () => new URLSearchParams(window.location.search);
const table = () => within(screen.getByRole('table', { name: 'Cosas' }));

beforeEach(() => {
  vi.mocked(relatedPageAction).mockReset();
});
afterEach(cleanup);

describe('a page of a search typed in the address, without cursors', () => {
  const pages = () =>
    vi.mocked(relatedPageAction).mockImplementation(async ({ query }) =>
      query.cursor === 'c2' ? answer('ULTIMA', null) : answer('PRIMERA', 'c2'),
    );

  it.each(['99', '2'])('page=%s goes to the last page there is', async (page) => {
    pages();
    at(`r.Order.customerId.q=a&r.Order.customerId.page=${page}`);
    render(<RelatedList payload={payload} parentRecordId="c1" />);
    await waitFor(() => expect(table().getByText('ULTIMA')).toBeTruthy());
    expect(table().queryByText('PRIMERA')).toBeNull();
    expect(address().get('r.Order.customerId.page')).toBe('2');
    expect(screen.getByRole('navigation', { name: 'Páginas de Cosas' }).textContent).toContain('de 15');
  });

  it('says there are none when the search finds none', async () => {
    vi.mocked(relatedPageAction).mockResolvedValue(answer(null, null));
    at('r.Order.customerId.q=zzz&r.Order.customerId.page=99');
    render(<RelatedList payload={payload} parentRecordId="c1" />);
    await waitFor(() => expect(screen.getByText('No encontramos resultados')).toBeTruthy());
    expect(address().get('r.Order.customerId.page')).toBeNull();
  });
});

describe('a record page loaded with a page in its address', () => {
  it('shows no rows of the first page while that page is on its way', async () => {
    vi.mocked(relatedPageAction).mockReturnValue(new Promise(() => {}));
    at('r.Order.customerId.page=99');
    const container = document.body.appendChild(document.createElement('div'));
    // The server does not see the address: it renders the first page.
    container.innerHTML = renderToString(<RelatedList payload={payload} parentRecordId="c1" />);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <RelatedList payload={payload} parentRecordId="c1" />);
    });
    expect(screen.queryByText('PRIMERA')).toBeNull();
    expect(screen.getByText('Cargando…')).toBeTruthy();
    await act(async () => root?.unmount());
    container.remove();
  });
});
