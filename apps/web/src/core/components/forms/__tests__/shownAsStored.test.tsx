// @vitest-environment jsdom
/** A retired option, a denied catalogue, the search by what people know and money as it is read. */

import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import type { FieldDefinition } from '@/core/types/customObjects';
import FieldWidget from '../FieldWidget';
import LookupField from '../LookupField';
import { resetLookupOptionsCache } from '../lookupOptions';

const field = (apiName: string, label: string, over: Partial<FieldDefinition> = {}) =>
  ({ id: apiName, apiName, label, kind: 'text', config: {}, required: false, ...over }) as FieldDefinition;

let held: unknown;
function Held({ of, initial }: { of: FieldDefinition; initial: unknown }) {
  const [value, setValue] = useState<unknown>(initial);
  // eslint-disable-next-line react-hooks/globals -- the test reads what would be saved
  held = value;
  return <FieldWidget field={of} value={value} onChange={setValue} inputId="value" />;
}

beforeEach(() => resetLookupOptionsCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a retired option of a picklist', () => {
  const channel = field('channel', 'Canal', { kind: 'picklist', config: { options: ['Web', 'Mostrador'] } });
  const offered = () => [...document.querySelectorAll('option')].map((o) => o.value);

  it('is shown as it is stored and stays if nobody touches it', () => {
    renderWithQuery(<Held of={channel} initial="Fax" />);
    expect((document.getElementById('value') as HTMLSelectElement).value).toBe('Fax');
    expect(held).toBe('Fax');
    expect(offered()).toEqual(['', 'Web', 'Mostrador', 'Fax']);
  });

  it('is not offered to a record that does not have it', () => {
    renderWithQuery(<Held of={channel} initial="Web" />);
    expect(offered()).toEqual(['', 'Web', 'Mostrador']);
  });
});

describe('money', () => {
  const price = field('priceCents', 'Precio', { kind: 'number' });
  const box = () => document.getElementById('value') as HTMLInputElement;

  it('is read with thousands separators and typed without them, with comma or point', () => {
    renderWithQuery(<Held of={price} initial={8450000} />);
    expect(box().value).toBe('84.500,00');
    fireEvent.focus(box());
    expect(box().value).toBe('84500');
    fireEvent.change(box(), { target: { value: '1234567,5' } });
    fireEvent.blur(box());
    expect(box().value).toBe('1.234.567,50');
    expect(held).toBe(123456750);
    fireEvent.focus(box());
    fireEvent.change(box(), { target: { value: '1000.25' } });
    fireEvent.blur(box());
    expect(box().value).toBe('1.000,25');
    expect(held).toBe(100025);
  });
});

const CLIENT = field('customerId', 'Cliente', { kind: 'lookup', config: { targetObjectKey: 'Customer' } });
const PRODUCT = field('productId', 'Producto', { kind: 'lookup', config: { targetObjectKey: 'Product' } });
const lookup = (of: FieldDefinition, grants?: string[]) => {
  const node = <LookupField field={of} value="" onChange={() => {}} inputId="value" />;
  renderWithQuery(
    grants ? (
      <PermissionProvider
        value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'user', grants }}
      >
        {node}
      </PermissionProvider>
    ) : (
      node
    ),
  );
  return document.getElementById('value') as HTMLInputElement;
};

describe('the search of a client or a product', () => {
  const answer = (items: Array<{ id: string; data: Record<string, unknown> }>) =>
    new Response(JSON.stringify({ items }), { status: 200 });
  const ALL = [{ id: 'c1', data: { Name: 'Ana Gómez' } }, { id: 'c2', data: { Name: 'Beto Ruiz' } }];

  it('asks the server, which also looks at phone and e-mail, even in a short catalogue', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const q = new URL(url, 'http://x').searchParams.get('q');
        if (q) asked.push(q);
        return answer(q === '341 555' ? [ALL[1]] : q ? [] : ALL);
      }),
    );
    const box = lookup(CLIENT);
    fireEvent.focus(box);
    await screen.findByRole('option', { name: 'Ana Gómez' });
    fireEvent.change(box, { target: { value: '341 555' } });
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Beto Ruiz']));
    expect(asked).toEqual(['341 555']);
  });

  it('matches names at once, before the server answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('q=') ? new Promise<Response>(() => {}) : answer(ALL))));
    const box = lookup(CLIENT);
    fireEvent.focus(box);
    await screen.findByRole('option', { name: 'Ana Gómez' });
    fireEvent.change(box, { target: { value: 'beto' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Beto Ruiz']);
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(screen.queryByText('Elegí una opción de la lista o borrá lo escrito.')).toBeNull();
  });

  const customer = (...keys: string[]) => ['customers:read', ...keys.map((k) => `customers.${k}:read`)];
  it.each([
    ['everything', CLIENT, customer('phone', 'email'), 'Buscar por nombre, teléfono o correo'],
    ['no phone', CLIENT, customer('email'), 'Buscar por nombre o correo'],
    ['neither', CLIENT, customer(), 'Buscar por nombre'],
    ['the SKU', PRODUCT, ['products:read', 'products.sku:read'], 'Buscar por nombre o SKU'],
    ['no SKU', PRODUCT, ['products:read'], 'Buscar por nombre'],
  ])('says what it looks at when the person reads %s', (_, of, grants, said) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer([])));
    expect(lookup(of, grants).placeholder).toBe(said);
  });

  it.each([403, 404])('says that the person may not see them (%s), with nothing to retry', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    lookup(CLIENT);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No tenés permiso para elegir «Cliente». Pedíselo a un administrador.',
    );
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });
});
