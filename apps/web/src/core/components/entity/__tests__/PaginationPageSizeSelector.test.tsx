// @vitest-environment jsdom
// Black-box: the "Por página" select reflects the pageSize in the URL (even a
// value outside the preset options) and changing it keeps the other params.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

let query = '';
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => '/sellium/customers',
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
}));

import PaginationPageSizeSelector from '../PaginationPageSizeSelector';

afterEach(() => {
  cleanup();
  replace.mockReset();
});

function select(): HTMLSelectElement {
  return screen.getByTestId('pagination-page-size') as HTMLSelectElement;
}

describe('PaginationPageSizeSelector', () => {
  it('shows pageSize=2 from the URL even though 2 is not a preset', () => {
    query = 'legacy=offset&pageSize=2';
    render(<PaginationPageSizeSelector objectApiName="Customer" defaultSize={2} />);
    expect(select().value).toBe('2');
    expect(select().selectedOptions[0]?.textContent).toBe('2');
  });

  it('shows limit=2 from the URL', () => {
    query = 'limit=2';
    render(<PaginationPageSizeSelector objectApiName="Customer" defaultSize={2} />);
    expect(select().value).toBe('2');
  });

  it('still shows a preset size and the default when the URL has none', () => {
    query = 'pageSize=50';
    const { unmount } = render(<PaginationPageSizeSelector objectApiName="Customer" />);
    expect(select().value).toBe('50');
    unmount();
    query = '';
    render(<PaginationPageSizeSelector objectApiName="Customer" />);
    expect(select().value).toBe('20');
  });

  it('changing the size keeps the other params and resets the page', () => {
    query = 'legacy=offset&pageSize=2&page=3&sort=-Name&filter[Name]=ana';
    render(<PaginationPageSizeSelector objectApiName="Customer" defaultSize={2} />);
    fireEvent.change(select(), { target: { value: '50' } });
    expect(replace).toHaveBeenCalledTimes(1);
    const url = new URL(String(replace.mock.calls[0]![0]), 'http://x');
    expect(url.searchParams.get('pageSize')).toBe('50');
    expect(url.searchParams.get('page')).toBeNull();
    expect(url.searchParams.get('legacy')).toBe('offset');
    expect(url.searchParams.get('sort')).toBe('-Name');
    expect(url.searchParams.get('filter[Name]')).toBe('ana');
  });
});
