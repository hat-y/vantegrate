// @vitest-environment node
//
// Names of referenced records: the pages of options answer what they can, only the rest is read one
// by one, a few at a time, and nothing independent waits in line. Only HTTP is faked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldDefinition } from '@/core/types/customObjects';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'jwt' }) }) }));
const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

const { hydrateLookupFieldOptions } = await import('@/core/lib/customObjectsClient');
const { loadRelatedListsForRecord } = await import('@/core/lib/registry/loadRelatedLists');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const record = (id: string, data: Record<string, unknown>) => ({
  id, objectId: 'o', data, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});
const page = (items: unknown[]) => json({ items, total: items.length, page: 1, pageSize: 100 });
const obj = (apiName: string) => ({ id: apiName, apiName, label: apiName, pluralLabel: apiName, isActive: true });
const field = (apiName: string, target?: string): FieldDefinition => ({
  id: apiName, objectId: 'o', apiName, label: apiName, kind: target ? 'lookup' : 'text', required: false,
  isUnique: false, defaultValue: null, config: target ? { objectApiName: target } : {}, isIndexed: false,
  isActive: true, displayOrder: 1, version: 1, createdAt: '', updatedAt: '',
});

let requests: URL[] = [];
let inFlight = 0;
let maxInFlight = 0;
let route: (url: URL) => Response | Promise<Response>;

beforeEach(() => {
  requests = [];
  inFlight = 0;
  maxInFlight = 0;
  backendFetch.mockReset().mockImplementation(async (_source: unknown, path: string) => {
    const url = new URL(path, 'http://api');
    requests.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    try {
      return await route(url);
    } finally {
      inFlight -= 1;
    }
  });
});

const oneByOne = () => requests.map((u) => u.pathname).filter((p) => /\/records\/[^/]+$/.test(p));
const lists = () => requests.filter((u) => u.pathname.endsWith('/records'));

describe('hydrateLookupFieldOptions', () => {
  it('reads each missing name once, at most six at a time, and one failure breaks nothing else', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `c${i}`);
    route = (url) => {
      if (url.pathname.endsWith('/records')) return page([]);
      const id = url.pathname.split('/').pop()!;
      if (id === 'c3') return json({ status: 403, code: 'FORBIDDEN' }, 403);
      if (id === 'c4') return json({ status: 500, code: 'INTERNAL' }, 500);
      return json(record(id, { Name: `Cliente ${id}` }));
    };
    const rows = [...ids, ...ids].map((id) => ({ data: { customerId: id, payerId: id } }));
    const options = await hydrateLookupFieldOptions(
      [field('customerId', 'Customer'), field('payerId', 'Customer')],
      rows,
    );
    expect(oneByOne()).toHaveLength(30);
    expect(maxInFlight).toBeLessThanOrEqual(6);
    const label = (id: string) => options.customerId!.find((o) => o.value === id)?.label;
    expect(label('c29')).toBe('Cliente c29');
    expect(label('c3')).toBe('No tenés permiso para verlo');
    expect(label('c4')).toBe('No se pudo cargar el nombre');
  });

  it('asks for the biggest page the API allows, so names in it cost no extra request', async () => {
    route = (url) =>
      page(Array.from({ length: Number(url.searchParams.get('pageSize')) }, (_, i) => record(`c${i}`, { Name: `N${i}` })));
    await hydrateLookupFieldOptions([field('customerId', 'Customer')], [{ data: { customerId: 'c99' } }]);
    expect(lists()[0]!.searchParams.get('pageSize')).toBe('100');
    expect(requests).toHaveLength(1);
  });
});

describe('related lists', () => {
  const named = (list: Awaited<ReturnType<typeof loadRelatedListsForRecord>>[number], id: string) =>
    list.lookupOptions!.ownerRef!.find((o) => o.value === id);
  const contacts = Array.from({ length: 20 }, (_, i) => record(`k${i}`, { Name: `K${i}`, customerId: 'x', ownerRef: `u${i % 10}` }));
  const schema = (p: string, fields: FieldDefinition[]) => json({ object: obj(p), fields: { items: fields } });
  const base = (url: URL, owners: unknown[]): Response | null => {
    const p = url.pathname;
    if (p === '/api/v1/objects') return json({ items: [obj('Customer'), obj('Contact'), obj('Owner')], total: 3 });
    if (p === '/api/v1/objects/Contact/schema') return schema('Contact', [field('Name'), field('customerId', 'Customer'), field('ownerRef', 'Owner')]);
    if (p.endsWith('/schema')) return schema('Other', []);
    if (p === '/api/v1/objects/Contact/records') return page(contacts);
    if (p === '/api/v1/objects/Customer/records') return page([]);
    if (p === '/api/v1/objects/Owner/records') return page(owners);
    return null;
  };

  it('takes the names from the options page and reads none of them again', async () => {
    const owners = Array.from({ length: 10 }, (_, i) => record(`u${i}`, { Name: `Dueño ${i}` }));
    route = (url) => base(url, owners) ?? json({}, 404);
    const [contactsList] = await loadRelatedListsForRecord('Customer', 'x');
    expect(oneByOne()).toEqual([]);
    expect(named(contactsList!, 'u7')).toEqual({ value: 'u7', label: 'Dueño 7' });
  });

  it('reads the names outside the page a few at a time and says why one is missing', async () => {
    route = (url) => {
      const known = base(url, []);
      if (known) return known;
      const id = url.pathname.split('/').pop()!;
      return id === 'u1' ? json({ status: 404, code: 'NOT_FOUND' }, 404) : json(record(id, { Name: `Dueño ${id}` }));
    };
    const [contactsList] = await loadRelatedListsForRecord('Customer', 'x');
    expect(oneByOne()).toHaveLength(10);
    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(named(contactsList!, 'u9')?.label).toBe('Dueño u9');
    expect(named(contactsList!, 'u1')).toEqual({ value: 'u1', label: 'No tenés permiso para verlo', unresolved: true });
  });

  it('an order has no list of its own lines', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    route = async (url) => {
      const p = url.pathname;
      if (p === '/api/v1/objects') return json({ items: [obj('Order'), obj('Shipment'), obj('Product')], total: 3 });
      if (p === '/api/v1/objects/Shipment/schema') return schema('Shipment', [field('Name'), field('orderId', 'Order')]);
      if (p.endsWith('/schema')) return schema('Other', []);
      if (p === '/api/v1/objects/Order/records/o1') {
        await held;
        return json({ id: 'o1', items: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', data: {} });
      }
      return page([]);
    };
    const loading = loadRelatedListsForRecord('Order', 'o1');
    await vi.waitFor(() => expect(requests.some((u) => u.pathname.endsWith('/Shipment/records'))).toBe(true));
    release();
    expect((await loading).length).toBe(1);
  });
});
