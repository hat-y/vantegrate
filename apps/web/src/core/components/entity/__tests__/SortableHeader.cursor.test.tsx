// @vitest-environment jsdom
// standard-record-header S11: a new order starts from the first page. A cursor belongs to the
// order it was issued for, so keeping it would skip rows or be refused.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const replace = vi.fn();
let query = '';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh: vi.fn() }),
  usePathname: () => '/sellium/productos',
  useSearchParams: () => new URLSearchParams(query),
}));

import SortableHeader from '../SortableHeader';

afterEach(() => {
  cleanup();
  replace.mockClear();
});

function click(search: string) {
  query = search;
  render(
    <table>
      <thead>
        <tr>
          <SortableHeader fieldApiName="Name" label="Nombre" fieldId="f-1" objectApiName="Product" />
        </tr>
      </thead>
    </table>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Nombre' }));
  return new URL(replace.mock.calls.at(-1)![0] as string, 'http://x').searchParams;
}

describe('sorting from a later page', () => {
  it('drops the cursor and the page, and keeps the search', () => {
    const next = click('q=silla&cursor=abc&limit=50');
    expect(next.get('sort')).toBe('Name');
    expect(next.get('cursor')).toBeNull();
    expect(next.get('q')).toBe('silla');
    expect(next.get('limit')).toBe('50');
  });

  it('third click removes the order and the cursor', () => {
    const next = click('q=silla&cursor=abc&sort=-Name');
    expect(next.get('sort')).toBeNull();
    expect(next.get('cursor')).toBeNull();
    expect(next.get('q')).toBe('silla');
  });
});
