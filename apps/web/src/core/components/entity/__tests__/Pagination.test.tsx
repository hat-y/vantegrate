// @vitest-environment node
// ---------------------------------------------------------------------------
// Pagination.test.tsx — RSC test for the Pagination control (PR3a).
//
// We render the component via ReactDOMServer.renderToString to confirm it
// produces static HTML (no client-side hooks). The PageSizeSelector is the
// only Client child; we mock it here so the RSC test stays RSC-pure.
//
// REQ-FE-PAGE-001..005.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';

vi.mock('../PaginationPageSizeSelector', () => ({
  default: ({ objectApiName }: { objectApiName: string; defaultSize?: number }) =>
    React.createElement('div', { 'data-testid': 'pagination-page-size-stub' }, objectApiName),
}));

import Pagination from '../Pagination';

function render(props: React.ComponentProps<typeof Pagination>): string {
  return renderToString(React.createElement(Pagination, props));
}

const baseProps = {
  apiName: 'Order',
  pageSize: 20,
  itemCount: 5,
  mode: 'cursor' as const,
};

describe('Pagination (RSC)', () => {
  it('renders Prev/Next + count + page size selector in cursor mode', () => {
    const html = render({ ...baseProps, prevHref: null, nextHref: '/sellium/orders?cursor=abc' });
    expect(html).toContain('data-testid="pagination"');
    expect(html).toContain('data-mode="cursor"');
    expect(html).toContain('data-testid="pagination-count"');
    expect(html).toContain('5 en esta página');
    expect(html).toContain('data-testid="pagination-prev-disabled"'); // no prev
    expect(html).toContain('data-testid="pagination-next"'); // <a href> for next
    expect(html).toContain('data-testid="pagination-page-size-stub"');
  });

  it.each([
    ['says the total of the question, without a range', { total: 72, nextHref: '/x?cursor=1' }, '>72 registros<'],
    ['says the total on the last page too', { total: 72, prevHref: '/x', itemCount: 12 }, '>72 registros<'],
    ['says one page is all there is', { itemCount: 1 }, '>1 registro<'],
    ['never calls the rows of a later page the total', { prevHref: '/x', itemCount: 12 }, '>12 en esta página<'],
  ])('cursor mode %s', (_name, props, text) => {
    expect(render({ ...baseProps, prevHref: null, nextHref: null, itemCount: 20, ...props })).toContain(text);
  });

  it('renders both Prev and Next as <a href> in cursor mode when both are present', () => {
    const html = render({
      ...baseProps,
      prevHref: '/sellium/orders?cursor=back',
      nextHref: '/sellium/orders?cursor=next',
    });
    expect(html).toContain('data-testid="pagination-prev"');
    expect(html).toContain('data-testid="pagination-next"');
    expect(html).toContain('href="/sellium/orders?cursor=back"');
    expect(html).toContain('href="/sellium/orders?cursor=next"');
  });

  it('disables Next when nextHref is null (last page)', () => {
    const html = render({ ...baseProps, prevHref: '/sellium/orders?cursor=back', nextHref: null });
    expect(html).toContain('data-testid="pagination-next-disabled"');
    expect(html).toContain('data-testid="pagination-prev"');
  });

  it('does NOT render page numbers in cursor mode (REQ-FE-PAGE-004)', () => {
    const html = render({ ...baseProps, prevHref: null, nextHref: '/x?cursor=1' });
    expect(html).not.toContain('data-testid="pagination-pages"');
  });

  it('renders page numbers in legacy mode (REQ-FE-PAGE-003)', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: '/sellium/orders?legacy=offset&page=2',
      nextHref: '/sellium/orders?legacy=offset&page=4',
      currentPage: 3,
      totalPages: 5,
    });
    expect(html).toContain('data-mode="legacy"');
    expect(html).toContain('data-testid="pagination-pages"');
    expect(html).toContain('data-testid="pagination-page-1"');
    expect(html).toContain('data-testid="pagination-page-2"');
    expect(html).toContain('data-testid="pagination-page-3"');
    expect(html).toContain('data-testid="pagination-page-4"');
    expect(html).toContain('data-testid="pagination-page-5"');
    expect(html).toContain('aria-current="page"'); // current page indicator
  });

  it('renders ellipsis when totalPages exceeds the page numbers cap', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: '/x?page=24',
      nextHref: '/x?page=26',
      currentPage: 25,
      totalPages: 50,
    });
    expect(html).toContain('data-testid="pagination-ellipsis"');
  });

  it('disables Prev at page 1 in legacy mode', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: null, // caller passes null when on the first page
      nextHref: '/x?page=2',
      currentPage: 1,
      totalPages: 5,
    });
    expect(html).toContain('data-testid="pagination-prev-disabled"');
    expect(html).toContain('data-testid="pagination-next"');
  });

  it('disables Next at the last page in legacy mode', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: '/x?page=4',
      nextHref: null,
      currentPage: 5,
      totalPages: 5,
    });
    expect(html).toContain('data-testid="pagination-prev"');
    expect(html).toContain('data-testid="pagination-next-disabled"');
  });

  it('honors a custom pageNumbers prop (parent-computed list)', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: null,
      nextHref: null,
      currentPage: 1,
      totalPages: 3,
      pageNumbers: [1, 2, 3],
    });
    expect(html).toContain('data-testid="pagination-page-1"');
    expect(html).toContain('data-testid="pagination-page-2"');
    expect(html).toContain('data-testid="pagination-page-3"');
  });

  it('numbered page links keep q, sort and filter params; only page/legacy change', () => {
    const html = render({
      ...baseProps,
      mode: 'legacy',
      prevHref: '/x?q=ana&sort=-name&filter%5Bstatus%5D=open&pageSize=50&legacy=offset&page=2',
      nextHref: '/x?q=ana&sort=-name&filter%5Bstatus%5D=open&pageSize=50&legacy=offset&page=4',
      currentPage: 3,
      totalPages: 5,
    });
    const hrefOf = (n: number): URLSearchParams => {
      const m = html.match(
        new RegExp(`<a [^>]*data-testid="pagination-page-${n}"[^>]*href="([^"]*)"`),
      ) ?? html.match(
        new RegExp(`<a [^>]*href="([^"]*)"[^>]*data-testid="pagination-page-${n}"`),
      );
      expect(m).not.toBeNull();
      return new URLSearchParams(m![1]!.replace(/&amp;/g, '&').replace(/^[^?]*\?/, ''));
    };
    const p4 = hrefOf(4);
    expect(p4.get('q')).toBe('ana');
    expect(p4.get('sort')).toBe('-name');
    expect(p4.get('filter[status]')).toBe('open');
    expect(p4.get('pageSize')).toBe('50');
    expect(p4.get('legacy')).toBe('offset');
    expect(p4.get('page')).toBe('4');
    const p1 = hrefOf(1);
    expect(p1.get('q')).toBe('ana');
    expect(p1.get('filter[status]')).toBe('open');
    expect(p1.get('page')).toBeNull();
  });
});
