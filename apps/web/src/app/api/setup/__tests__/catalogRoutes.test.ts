// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAppDto, AdminTabDto, MeResponse } from '@vantegrate/api-types';
import {
  startStubBackend,
  type StubReply,
  type StubRequest,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as tabCatalog from '../tab-catalog/route';
import * as objectCatalog from '../object-catalog/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const me = vi.hoisted(() => ({ reply: undefined as undefined | { status: number; body: string } }));
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const asAdmin = () => ({ status: 200, body: JSON.stringify(meBody(['setup:manage'])) });
const json = (body: unknown): StubReply => ({ body: JSON.stringify(body) });

const start = (inner: (r: StubRequest) => StubReply) =>
  startStubBackend((r) => (r.url === ME_URL ? (me.reply ?? asAdmin()) : inner(r)));
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const tabOf = (over: Partial<AdminTabDto>): AdminTabDto => ({
  slug: 't',
  label: 'T',
  licensed: true,
  config: {},
  sortOrder: 0,
  isActive: true,
  isSystem: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const appOf = (over: Partial<AdminAppDto>): AdminAppDto => ({
  slug: 'a',
  label: 'A',
  licensed: true,
  sortOrder: 0,
  isActive: true,
  isSystem: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  tabs: [],
  ...over,
});

const NAV = {
  apps: [
    appOf({
      slug: 'sellium',
      label: 'Sellium',
      tabs: [
        tabOf({ slug: 'chat-console', label: 'Chat Console', componentKey: 'ChatConsole' }),
        tabOf({ slug: 'customers', label: 'Clientes', objectApiName: 'Customer', objectActive: true }),
        tabOf({ slug: 'old', label: 'Viejo', componentKey: 'Old', isActive: false }),
        tabOf({ slug: 'gone', label: 'Sin objeto', objectApiName: 'Gone', objectActive: false }),
      ],
    }),
    appOf({
      slug: 'mi-app',
      label: 'Mi app',
      isSystem: false,
      tabs: [tabOf({ slug: 'panel-x', label: 'Panel', componentKey: 'Panel' })],
    }),
    appOf({
      slug: 'oculta',
      label: 'Oculta',
      isActive: false,
      tabs: [tabOf({ slug: 'z', label: 'Z', componentKey: 'Z' })],
    }),
  ],
};

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

async function up(inner: (r: StubRequest) => StubReply) {
  stub = await start(inner);
  process.env.BACK_URL = stub.url;
}

describe('GET /api/setup/tab-catalog', () => {
  it('reads /api/v1/admin/navigation only and keeps raw slugs (chat-console stays chat-console)', async () => {
    await up(() => json(NAV));
    const res = await tabCatalog.GET();
    expect(res.status).toBe(200);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/navigation',
    ]);
    expect(upstream()[0].headers.cookie).toBe(`vantegrate_session=${jar.session}`);
    expect(upstream()[0].headers.host).toBe('acme.localhost:3000');
    const { tabs } = (await res.json()) as {
      tabs: { appName: string; tabSlug: string; permApp: string; permTab: string }[];
    };
    const keys = tabs.map((t) => `${t.permApp}.${t.permTab}`);
    expect(keys).toEqual(['mi-app.panel-x', 'sellium.chat-console', 'sellium.customers']);
    expect(tabs.every((t) => t.permTab === t.tabSlug && t.permApp === t.appName)).toBe(true);
  });

  it('is fail-closed: 403 without setup:manage and no upstream call', async () => {
    await up(() => json(NAV));
    me.reply = { status: 200, body: JSON.stringify(meBody(['orders:read'])) };
    expect((await tabCatalog.GET()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('relays an upstream failure instead of falling back to a static list', async () => {
    await up(() => ({ status: 500, body: JSON.stringify({ code: 'INTERNAL', status: 500 }) }));
    const res = await tabCatalog.GET();
    expect(res.status).toBeGreaterThanOrEqual(500);
  });

  it.each([
    ['not JSON', '<html>proxy error</html>'],
    ['JSON null', 'null'],
    ['an object without apps', '{}'],
    ['apps that is not a list', '{"apps":"sellium"}'],
    ['a bare list', '[]'],
    ['apps whose tabs are not a list', '{"apps":[{"slug":"sellium","label":"S","isActive":true,"tabs":"x"}]}'],
  ])('a 200 with a malformed body (%s) answers 502 and no catalog', async (_name, body) => {
    await up(() => ({ status: 200, body }));
    const res = await tabCatalog.GET();
    expect(res.status).toBe(502);
    const out = (await res.json()) as { error: string; tabs?: unknown };
    expect(out.error).toBe('No se pudo armar el catálogo de tabs.');
    expect(out.tabs).toBeUndefined();
  });

  it('an empty but well-formed navigation is a valid, empty catalog', async () => {
    await up(() => json({ apps: [] }));
    const res = await tabCatalog.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tabs: [] });
  });
});

describe('GET /api/setup/object-catalog', () => {
  const object = (apiName: string, over: object = {}) => ({
    id: apiName,
    apiName,
    isSystem: apiName === 'Customer',
    label: apiName,
    pluralLabel: apiName + 's',
    isActive: true,
    version: 1,
    createdAt: '',
    updatedAt: '',
    permissionResource: apiName.toLowerCase(),
    owd: 'Private',
    ...over,
  });

  it('uses /api/v1/objects (never the legacy /api/objects) and the v1 schema', async () => {
    await up((r) => {
      if (r.url.startsWith('/api/v1/objects?')) {
        return json({ items: [object('Customer'), object('Gizmo__c')], total: 2, page: 1, pageSize: 100 });
      }
      if (r.url.startsWith('/api/v1/objects/')) {
        return json({
          object: object('x'),
          fields: { items: [{ apiName: 'Name', label: 'Nombre', isActive: true, displayOrder: 1 }] },
        });
      }
      return { status: 404, body: '{}' };
    });
    const res = await objectCatalog.GET();
    expect(res.status).toBe(200);
    const urls = upstream().map((r) => r.url).sort();
    expect(urls).toEqual([
      '/api/v1/objects/Customer/schema',
      '/api/v1/objects/Gizmo__c/schema',
      '/api/v1/objects?page=1&pageSize=100',
    ]);
    expect(urls.some((u) => u.startsWith('/api/objects'))).toBe(false);
    const body = (await res.json()) as { objects: { apiName: string }[]; fields: unknown[] };
    expect(body.objects.map((o) => o.apiName).sort()).toEqual(['Customer', 'Gizmo__c']);
    expect(body.fields).toHaveLength(2);
  });

  it('403 without setup:manage and no upstream call', async () => {
    await up(() => json({}));
    me.reply = { status: 200, body: JSON.stringify(meBody([])) };
    expect((await objectCatalog.GET()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });
});
