// @vitest-environment jsdom
// A text/number field that has lookup options is offered as a select only
// where an option id is the value. Criteria saved before (contains, ranges,
// free text) keep their operator and value, and survive Aplicar unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import type { FieldDefinition } from '@/custom/types/customObjects';

let query = '';
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => '/sellium/products',
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
}));

import FilterPanelTrigger from '../FilterPanelTrigger';

afterEach(() => {
  cleanup();
  replace.mockReset();
});

function field(apiName: string, label: string, kind: string): FieldDefinition {
  return {
    id: apiName, objectId: 'o', apiName, label, kind, required: false, isUnique: false,
    defaultValue: null, config: {}, isIndexed: false, isActive: true, displayOrder: 1,
    version: 1, createdAt: '', updatedAt: '',
  } as FieldDefinition;
}

const OPTIONS = {
  familyId: [
    { value: 'cat-a', label: 'Categoria A' },
    { value: 'cat-b', label: 'Categoria B' },
  ],
  weightId: [{ value: '1', label: 'Liviano' }],
};

function open(search: string) {
  query = search;
  render(
    <FilterPanelTrigger
      objectKey="Product"
      fields={[field('familyId', 'Categoría', 'text'), field('weightId', 'Peso', 'number')]}
      lookupOptions={OPTIONS}
    />,
  );
  fireEvent.click(screen.getByTestId('filter-panel-trigger'));
}

describe('saved criteria on a text/number field that has options', () => {
  it('shows a saved "contiene" with its free text as-is, not as a select', () => {
    open('filter[familyId__like]=%25ana%25');
    expect((screen.getByLabelText('Operador de Categoría') as HTMLSelectElement).value).toBe('__like');
    const value = screen.getByLabelText('Valor de Categoría') as HTMLInputElement;
    expect(value.tagName).toBe('INPUT');
    expect(value.value).toBe('ana');
  });

  it('shows a saved equality on an option as the selected option', () => {
    open('filter[familyId]=cat-b');
    const value = screen.getByLabelText('Valor de Categoría') as HTMLSelectElement;
    expect(value.tagName).toBe('SELECT');
    expect(value.value).toBe('cat-b');
  });

  it('keeps a saved numeric range as two number inputs', () => {
    open('filter[weightId__between]=1,5');
    expect((screen.getByLabelText('Operador de Peso') as HTMLSelectElement).value).toBe('__between');
    expect((screen.getByLabelText('Peso desde') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('Peso hasta') as HTMLInputElement).value).toBe('5');
  });

  it('editing the free text and applying keeps the contains clause', () => {
    open('filter[familyId__like]=%25ana%25');
    fireEvent.change(screen.getByLabelText('Valor de Categoría'), { target: { value: 'ben' } });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));
    const url = new URL(String(replace.mock.calls.at(-1)![0]), 'http://x');
    expect(url.searchParams.get('filter[familyId__like]')).toBe('%ben%');
  });

  it('switching the row to "es igual a" offers the options as a select', () => {
    open('filter[familyId__like]=%25ana%25');
    fireEvent.change(screen.getByLabelText('Operador de Categoría'), { target: { value: '__eq' } });
    const value = screen.getByLabelText('Valor de Categoría') as HTMLSelectElement;
    expect(value.tagName).toBe('SELECT');
    expect(Array.from(value.options).map((o) => o.text)).toContain('Categoria A');
  });

  it('a new row on such a field starts on "es igual a" with the option select', () => {
    open('');
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    expect((screen.getByLabelText('Operador de Categoría') as HTMLSelectElement).value).toBe('__eq');
    expect((screen.getByLabelText('Valor de Categoría') as HTMLSelectElement).tagName).toBe('SELECT');
  });
});
