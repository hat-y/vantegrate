// @vitest-environment node
//
// A field that points at another record is a link only when its name was obtained; otherwise it
// says why, and the identifier never reaches the screen (S17). Only HTTP is faked.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';
import type { FieldDefinition } from '@/core/types/customObjects';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
  headers: async () => new Headers(),
}));

import FieldView from '@/core/components/entity/FieldView';
import { hydrateLookupFieldOptions } from '@/core/lib/customObjectsClient';
import { loadRelatedListsForRecord } from '@/core/lib/registry/loadRelatedLists';

const ID = '0198a000-0000-7000-8000-000000000001';
const DENIED = 'No tenés permiso para verlo';
const FAILED = 'No se pudo cargar el nombre';

const field = (apiName: string, kind: string, target?: string): FieldDefinition => ({
  id: `f-${apiName}`,
  objectId: 'o',
  apiName,
  label: apiName,
  kind: kind as FieldDefinition['kind'],
  required: false,
  isUnique: false,
  defaultValue: null,
  config: target ? { objectApiName: target } : {},
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
});

let stub: Awaited<ReturnType<typeof startStubBackend>>;
let routes: (path: string) => { status?: number; body: unknown };

beforeEach(async () => {
  stub = await startStubBackend((req: StubRequest) => {
    const found = routes(decodeURIComponent(req.url.split('?')[0]));
    return { status: found.status ?? 200, body: JSON.stringify(found.body) };
  });
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

const problem = (status: number) => ({ status, body: { status, code: 'X' } });
const envelope = (id: string, data: Record<string, unknown>) => ({
  id,
  objectId: 'o',
  data,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  createdBy: 'u',
  lastModifiedBy: 'u',
});
const page = (items: unknown[]) => ({ body: { items, total: items.length, page: 1, pageSize: 50 } });

async function view(target = 'Customer') {
  const f = field('customerId', 'lookup', target);
  const options = await hydrateLookupFieldOptions([f], [{ data: { customerId: ID } }]);
  return renderToStaticMarkup(<FieldView field={f} value={ID} lookupOptions={options} />);
}

describe('campo que apunta a otro registro', () => {
  it('es un enlace con el nombre aunque no esté en la primera página de opciones', async () => {
    routes = (p) => (p.endsWith(`/records/${ID}`) ? { body: envelope(ID, { Name: 'Ana' }) } : page([]));
    const html = await view();
    expect(html).toContain(`href="/sellium/customers/${ID}"`);
    expect(html).toContain('Ana');
  });

  it.each([
    [403, DENIED],
    [404, DENIED],
    [500, FAILED],
  ])('con %s no es enlace, dice por qué y no muestra el identificador', async (status, text) => {
    routes = () => problem(status);
    const html = await view();
    expect(html).toContain(text);
    expect(html).not.toContain('href=');
    expect(html).not.toContain(ID);
  });

  it('un registro sin nombre no muestra el identificador', async () => {
    routes = (p) => (p.endsWith(`/records/${ID}`) ? { body: envelope(ID, {}) } : page([]));
    const html = await view();
    expect(html).toContain('Sin nombre');
    expect(html.replace(/href="[^"]*"/, '')).not.toContain(ID);
  });

  it('un objeto prohibido no rompe los otros campos', async () => {
    const fields = [field('customerId', 'lookup', 'Customer'), field('productId', 'lookup', 'Product')];
    routes = (p) => {
      if (p.includes('/Customer/')) return problem(403);
      return page([envelope('p1', { Name: 'Yerba' })]);
    };
    const options = await hydrateLookupFieldOptions(fields, [{ data: { customerId: ID, productId: 'p1' } }]);
    expect(options.productId).toEqual([{ value: 'p1', label: 'Yerba' }]);
    expect(options.customerId?.map((o) => o.label)).toEqual([DENIED]);
  });
});

describe('cómo se llama y a dónde lleva', () => {
  it('un pedido sin nombre se llama por su número', async () => {
    routes = (p) =>
      p.endsWith(`/records/${ID}`)
        ? { body: { ...envelope(ID, { orderNumber: 'ORD-2026-007' }), items: [] } }
        : page([]);
    expect(await view('Order')).toContain('ORD-2026-007');
  });

  it('un objeto propio no tiene ficha: muestra el nombre sin enlace', async () => {
    routes = (p) => (p.endsWith(`/records/${ID}`) ? { body: envelope(ID, { Name: 'Falla' }) } : page([]));
    const html = await view('Ticket__c');
    expect(html).toContain('Falla');
    expect(html).not.toContain('href=');
  });
});

describe('listas relacionadas', () => {
  const object = (apiName: string) => ({ apiName, label: apiName, pluralLabel: `${apiName}s`, isActive: true });
  const schema = (fields: FieldDefinition[]) => ({ body: { fields: { items: fields, total: fields.length } } });

  it('una referencia prohibida dice que no hay permiso, sin identificador', async () => {
    routes = (p) => {
      if (p === '/api/v1/objects') return page([object('Customer'), object('Contact')]);
      if (p === '/api/v1/objects/Customer/schema') return schema([]);
      if (p === '/api/v1/objects/Contact/schema') {
        return schema([field('Name', 'text'), field('customerId', 'lookup', 'Customer'), field('productId', 'lookup', 'Product')]);
      }
      if (p === '/api/v1/objects/Contact/records') return page([envelope('c1', { Name: 'Beto', productId: ID })]);
      return problem(403);
    };
    const [list] = await loadRelatedListsForRecord('Customer', 'cu1');
    expect(list?.lookupLabels?.productId ?? {}).toEqual({});
    expect(list?.lookupIssues?.productId).toEqual({ [ID]: DENIED });
  });

  it('una línea de pedido cuyo producto no se puede ver lo dice', async () => {
    routes = (p) => {
      if (p === '/api/v1/objects') return page([object('Order'), object('Product')]);
      if (p.endsWith('/schema')) return problem(403);
      if (p === '/api/v1/objects/Order/records/o1') {
        return { body: { ...envelope('o1', {}), items: [{ id: 'l1', productId: ID, qty: 2 }] } };
      }
      return problem(403);
    };
    const [lines] = await loadRelatedListsForRecord('Order', 'o1');
    expect(lines?.items[0]?.data).toMatchObject({ Name: DENIED, unresolved: true });
  });
});
