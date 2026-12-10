// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreateMutingSetRequest,
  MeResponse,
  MutingSet,
  UpdateMutingSetRequest,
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

import * as muting from '../muting-permission-sets/route';
import * as mutingByKey from '../muting-permission-sets/[key]/route';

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
const aMuting: MutingSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13',
  key: 'team-muting',
  label: 'Team muting',
  permissionSetGroupId: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  permissionSetGroupKey: 'team',
  mutes: ['orders:delete'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const req = (method: string, body?: string, query = '') =>
  new Request(`http://localhost:3000/api/setup/muting-permission-sets${query}`, {
    method,
    body,
  }) as never;
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: USER_ID, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStub((r) => (r.method === 'DELETE' ? { status: 204 } : { body: '{}' }));
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

const create: CreateMutingSetRequest = {
  key: 'team-muting',
  label: 'Team muting',
  permissionSetGroupKey: 'team',
  mutes: ['orders:delete'],
};
const update: UpdateMutingSetRequest = { label: 'L', description: null, mutes: [] };
const key = ctx({ key: 'a b' });

const CASES = [
  {
    name: 'GET muting sets',
    call: () => muting.GET(req('GET')),
    method: 'GET',
    url: '/api/v1/muting-permission-sets',
    body: '',
  },
  {
    name: 'GET muting sets of a group',
    call: () => muting.GET(req('GET', undefined, '?permissionSetGroupKey=team')),
    method: 'GET',
    url: '/api/v1/muting-permission-sets?permissionSetGroupKey=team',
    body: '',
  },
  {
    name: 'POST muting set',
    call: () => muting.POST(req('POST', JSON.stringify(create))),
    method: 'POST',
    url: '/api/v1/muting-permission-sets',
    body: JSON.stringify(create),
  },
  {
    name: 'GET muting set',
    call: () => mutingByKey.GET(req('GET'), key),
    method: 'GET',
    url: '/api/v1/muting-permission-sets/a%20b',
    body: '',
  },
  {
    name: 'PUT muting set',
    call: () => mutingByKey.PUT(req('PUT', JSON.stringify(update)), key),
    method: 'PUT',
    url: '/api/v1/muting-permission-sets/a%20b',
    body: JSON.stringify(update),
  },
  {
    name: 'DELETE muting set',
    call: () => mutingByKey.DELETE(req('DELETE'), key),
    method: 'DELETE',
    url: '/api/v1/muting-permission-sets/a%20b',
    body: '',
  },
];

describe('muting BFF -> Rust /api/v1/muting-permission-sets', () => {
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
    expect(await res.json()).toEqual({ error: 'No tienes permiso para administrar la configuración.' });
    expect(upstream()).toHaveLength(0);
  });

  it('the list path is fixed: a hostile query is only appended as a query string', async () => {
    const hostile = '?permissionSetGroupKey=team&next=/api/v1/auth/me&path=/api/v1/admin/navigation';
    const res = await muting.GET(req('GET', undefined, hostile));
    expect(res.status).toBe(200);
    expect(upstream()).toHaveLength(1);
    expect(upstream()[0].method).toBe('GET');
    expect(upstream()[0].url).toBe(`/api/v1/muting-permission-sets${hostile}`);
  });

  it('relays the typeshare muting set and the problem+json errors untouched', async () => {
    await stub.close();
    stub = await startStub((r) =>
      r.method === 'POST'
        ? {
            status: 409,
            body: JSON.stringify({ code: 'GROUP_HAS_MUTING_SET', status: 409 }),
          }
        : { body: JSON.stringify(aMuting) },
    );
    process.env.BACK_URL = stub.url;
    expect(await (await mutingByKey.GET(req('GET'), ctx({ key: 'team-muting' }))).json()).toEqual(aMuting);
    const dup = await muting.POST(req('POST', JSON.stringify(create)));
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ code: 'GROUP_HAS_MUTING_SET', status: 409 });
  });
});
