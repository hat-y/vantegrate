// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminNavigationDto,
  CreateAppRequest,
  CreateTabRequest,
  MeResponse,
  ReorderRequest,
  UpdateAppRequest,
  UpdateTabRequest,
} from '@vantegrate/api-types';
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

import * as list from '../navigation/route';
import * as apps from '../navigation/apps/route';
import * as appsOrder from '../navigation/apps/order/route';
import * as app from '../navigation/apps/[slug]/route';
import * as tabs from '../navigation/apps/[slug]/tabs/route';
import * as tabsOrder from '../navigation/apps/[slug]/tabs/order/route';
import * as tab from '../navigation/apps/[slug]/tabs/[tab]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const me = vi.hoisted(() => ({ reply: undefined as undefined | { status: number; body: string } }));
const asAdmin = () => ({ status: 200, body: JSON.stringify(meBody(['setup:manage'])) });

const startStub = (inner: StubReply | ((r: StubRequest) => StubReply)) =>
  startStubBackend((r) => {
    if (r.url === ME_URL) return me.reply ?? asAdmin();
    return typeof inner === 'function' ? inner(r) : inner;
  });
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const USER_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';

const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/navigation', { method, body }) as never;
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: USER_ID, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStub({ body: '{}' });
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

const createApp: CreateAppRequest = { slug: 'ventas', label: 'Ventas', icon: 'cart' };
const updateApp: UpdateAppRequest = { label: 'Ventas 2', isActive: false };
const order: ReorderRequest = { slugs: ['arconte', 'sellium'] };
const createTab: CreateTabRequest = { slug: 'chat-console', label: 'Chat', componentKey: 'Chat' };
const updateTab: UpdateTabRequest = { label: 'Chat 2', isActive: false };
const slug = ctx({ slug: 'my-app' });
const slugTab = ctx({ slug: 'my-app', tab: 'chat-console' });

const CASES = [
  { name: 'GET list', call: () => list.GET(), method: 'GET', url: '/api/v1/admin/navigation', body: '' },
  {
    name: 'POST app',
    call: () => apps.POST(req('POST', JSON.stringify(createApp))),
    method: 'POST',
    url: '/api/v1/admin/navigation/apps',
    body: JSON.stringify(createApp),
  },
  {
    name: 'PUT app order',
    call: () => appsOrder.PUT(req('PUT', JSON.stringify(order))),
    method: 'PUT',
    url: '/api/v1/admin/navigation/apps/order',
    body: JSON.stringify(order),
  },
  {
    name: 'PATCH app',
    call: () => app.PATCH(req('PATCH', JSON.stringify(updateApp)), slug),
    method: 'PATCH',
    url: '/api/v1/admin/navigation/apps/my-app',
    body: JSON.stringify(updateApp),
  },
  {
    name: 'POST tab',
    call: () => tabs.POST(req('POST', JSON.stringify(createTab)), slug),
    method: 'POST',
    url: '/api/v1/admin/navigation/apps/my-app/tabs',
    body: JSON.stringify(createTab),
  },
  {
    name: 'PUT tab order',
    call: () => tabsOrder.PUT(req('PUT', JSON.stringify(order)), slug),
    method: 'PUT',
    url: '/api/v1/admin/navigation/apps/my-app/tabs/order',
    body: JSON.stringify(order),
  },
  {
    name: 'PATCH tab',
    call: () => tab.PATCH(req('PATCH', JSON.stringify(updateTab)), slugTab),
    method: 'PATCH',
    url: '/api/v1/admin/navigation/apps/my-app/tabs/chat-console',
    body: JSON.stringify(updateTab),
  },
];

describe('navigation admin BFF -> Rust /api/v1/admin/navigation', () => {
  it.each(CASES)('$name hits the exact Rust path, method, body, Host and cookie', async (c) => {
    const res = await c.call();
    expect(res.status).toBeLessThan(300);
    expect(upstream()).toHaveLength(1);
    const seen = upstream()[0];
    expect(seen.method).toBe(c.method);
    expect(seen.url).toBe(c.url);
    expect(seen.body).toBe(c.body);
    expect(seen.headers.cookie).toBe(`vantegrate_session=${jar.session}`);
    expect(seen.headers.host).toBe('acme.localhost:3000');
  });

  it.each(CASES)('$name answers 401 without a session and never calls the backend', async (c) => {
    jar.session = undefined;
    const res = await c.call();
    expect(res.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });

  it.each(CASES)('$name answers 403 without setup:manage and never calls the route', async (c) => {
    me.reply = { status: 200, body: JSON.stringify(meBody(['orders:read'])) };
    const res = await c.call();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'No tenés permiso para administrar la configuración.' });
    expect(upstream()).toHaveLength(0);
  });

  it('encodes path slugs so they cannot escape the route', async () => {
    await app.PATCH(req('PATCH', '{}'), ctx({ slug: '../x?y' }));
    expect(upstream()[0].url).toBe('/api/v1/admin/navigation/apps/..%2Fx%3Fy');
  });

  it('relays the typeshare navigation and the problem+json errors untouched', async () => {
    const nav: AdminNavigationDto = { apps: [], products: [] };
    await stub.close();
    stub = await startStub((r) =>
      r.method === 'POST'
        ? { status: 409, body: JSON.stringify({ code: 'DUPLICATE_APP', status: 409, detail: 'x' }) }
        : { body: JSON.stringify(nav) },
    );
    process.env.BACK_URL = stub.url;
    expect(await (await list.GET()).json()).toEqual(nav);
    const dup = await apps.POST(req('POST', JSON.stringify(createApp)));
    expect(dup.status).toBe(409);
    expect((await dup.json()).code).toBe('DUPLICATE_APP');
  });
});
