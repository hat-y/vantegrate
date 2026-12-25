// @vitest-environment jsdom
//
// When the list of a reference is capped, typing also asks the server. Only HTTP is faked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import LookupField from '@/core/components/forms/LookupField';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';

const field: FieldDefinition = {
  id: 'f', objectId: 'o', apiName: 'customerId', label: 'Cliente', kind: 'lookup', required: false,
  isUnique: false, defaultValue: null, config: { objectApiName: 'Customer' }, isIndexed: false,
  isActive: true, displayOrder: 1, version: 1, createdAt: '', updatedAt: '',
};
const capped = Array.from({ length: 100 }, (_, i) => ({ value: `id-${i}`, label: `Cliente ${i}` }));

type Call = { url: URL; signal: AbortSignal; answer: (names: string[], more?: boolean, status?: number) => void };
let calls: Call[] = [];
const fetchMock = vi.fn((input: string, init?: RequestInit) => {
  return new Promise((resolve, reject) => {
    const signal = init?.signal as AbortSignal;
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    calls.push({
      url: new URL(input, 'http://web'),
      signal,
      answer: (names, more = false, status = 200) =>
        resolve({
          ok: status < 400,
          status,
          json: async () => ({
            items: names.map((name) => ({ id: `s-${name}`, data: { Name: name, stock: 3 } })),
            nextCursor: more ? 'next' : null,
          }),
        }),
    });
  });
});

beforeEach(() => {
  calls = [];
  resetLookupOptionsCache();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const input = () => screen.getByRole('combobox') as HTMLInputElement;
const names = () => screen.queryAllByRole('option').map((o) => o.textContent);
const type = (value: string) => fireEvent.change(input(), { target: { value } });

function Controlled({ of = field, options, onChange }: { of?: FieldDefinition; options: typeof capped; onChange: (id: string) => void }) {
  const [value, setValue] = React.useState('');
  return (
    <LookupField field={of} value={value} options={options} onChange={(id) => { setValue(id); onChange(id); }} />
  );
}
function open(options = capped, of?: FieldDefinition) {
  const onChange = vi.fn();
  renderWithQuery(<Controlled of={of} options={options} onChange={onChange} />);
  act(() => input().focus());
  return onChange;
}
const asked = (n: number) => waitFor(() => expect(calls).toHaveLength(n));
// The query client tells React on the next tick.
const answer = (i: number, list: string[], more?: boolean, status?: number) =>
  act(async () => {
    calls[i]!.answer(list, more, status);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

describe('búsqueda de una referencia con la lista recortada', () => {
  it('pregunta al servidor una vez al dejar de escribir y elige por id', async () => {
    const onChange = open();
    type('Ze');
    type('Zeta');
    expect(calls).toHaveLength(0);
    await asked(1);
    expect(calls[0]!.url.pathname).toBe('/api/objects/Customer/records');
    expect(calls[0]!.url.searchParams.get('q')).toBe('Zeta');
    await answer(0, ['Zeta SA']);
    expect(names()).toEqual(['Zeta SA']);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('s-Zeta SA');
    expect(input().value).toBe('Zeta SA');
  });

  it('muestra lo que coincide aunque el nombre no contenga lo escrito', async () => {
    open();
    type('ventas@zeta');
    await asked(1);
    await answer(0, ['Zeta SA']);
    expect(names()).toEqual(['Zeta SA']);
  });

  it('mientras busca deja lo anterior, cancela la pregunta vieja y no acepta Enter', async () => {
    const onChange = open();
    type('Zeta');
    await asked(1);
    await answer(0, ['Zeta SA']);
    type('Omega');
    expect(names()).toEqual(['Zeta SA']);
    expect(screen.getByText('Buscando…')).toBeTruthy();
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    await asked(2);
    type('Sigma');
    await asked(3);
    expect(calls[1]!.signal.aborted).toBe(true);
    await answer(2, ['Sigma SRL']);
    await answer(1, ['Omega vieja']);
    expect(names()).toEqual(['Sigma SRL']);
  });

  it('dice cuando hay más resultados', async () => {
    open();
    expect(screen.getByText('Hay más: escribí para buscar.')).toBeTruthy();
    type('a');
    await asked(1);
    await answer(0, ['Alfa'], true);
    expect(screen.getByText('Hay más resultados. Escribí más para acotar.')).toBeTruthy();
  });

  it('si la búsqueda falla lo dice y deja elegir de lo cargado', async () => {
    open();
    type('Cliente 7');
    await asked(1);
    await answer(0, [], false, 500);
    expect(screen.getByText('No se pudo buscar. Se muestran las opciones cargadas.')).toBeTruthy();
    expect(names()[0]).toBe('Cliente 7');
  });

  // Clients and products are also found by phone, e-mail or SKU, which only the server looks at.
  it('con la lista completa de un objeto que se conoce por su nombre no pregunta nada', async () => {
    open(capped.slice(0, 99), { ...field, config: { objectApiName: 'Company' } });
    type('Zeta');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(calls).toHaveLength(0);
    expect(screen.getByText('Sin coincidencias')).toBeTruthy();
  });
});
