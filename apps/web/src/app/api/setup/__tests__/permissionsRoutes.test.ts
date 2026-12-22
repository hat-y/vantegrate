// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AssignmentsResponse,
  CreateGroupRequest,
  CreatePermissionSetRequest,
  Group,
  MeResponse,
  PermissionSet,
  UsersResponse,
} from '@vantegrate/api-types';
import {
  startStubBackend,
  type StubReply,
  type StubRequest,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

// Only the ambient Next request context is faked (cookie jar + public Host);
// the backend is a real local server that records what arrives on the wire.
const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as sets from '../permission-sets/route';
import * as setByKey from '../permission-sets/[key]/route';
import * as setAssignments from '../permission-sets/[key]/assignments/route';
import * as groups from '../permission-set-groups/route';
import * as groupByKey from '../permission-set-groups/[key]/route';
import * as groupComponents from '../permission-set-groups/[key]/components/route';
import * as groupAssignments from '../permission-set-groups/[key]/assignments/route';
import * as users from '../users/route';
import * as userSet from '../users/[id]/permission-sets/[key]/route';
import * as userGroup from '../users/[id]/permission-set-groups/[key]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
// What GET /api/v1/auth/me answers: the gate asks Rust for setup:manage.
const me = vi.hoisted(() => ({ reply: undefined as undefined | { status: number; body: string } }));
const asAdmin = () => ({ status: 200, body: JSON.stringify(meBody(['setup:manage', 'orders:read'])) });

// Stub backend that also answers /me; everything else goes to `inner`.
const startStub = (inner: StubReply | ((r: StubRequest) => StubReply)) =>
  startStubBackend((r) => {
    if (r.url === ME_URL) return me.reply ?? asAdmin();
    return typeof inner === 'function' ? inner(r) : inner;
  });
// Requests that reached the target route (the /me lookup is not one of them).
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const USER_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';

const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Sales',
  grants: ['orders:read'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const aGroup: Group = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'team',
  label: 'Team',
  componentSets: [{ id: aSet.id, key: aSet.key, label: aSet.label }],
  createdAt: aSet.createdAt,
  updatedAt: aSet.updatedAt,
};
const usersPayload: UsersResponse = {
  users: [
    {
      id: USER_ID,
      email: 'ana@acme.test',
      displayName: 'Ana',
      isActive: true,
      createdAt: aSet.createdAt,
    },
  ],
};
const assignmentsPayload: AssignmentsResponse = {
  assignments: [
    { userId: USER_ID, email: 'ana@acme.test', displayName: 'Ana', grantedAt: aSet.createdAt },
  ],
};

const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/x', { method, body }) as never;
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  // A Rust access token: no admin/user role claim, the backend decides setup:manage.
  jar.session = jwt.sign({ sub: USER_ID, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStub((r) => (r.method === 'DELETE' && !r.body ? { status: 204 } : { body: '{}' }));
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

const createSet: CreatePermissionSetRequest = {
  key: 'sales',
  label: 'Sales',
  description: 'd',
  grants: ['orders:read'],
};
const createGroup: CreateGroupRequest = { key: 'team', label: 'Team', initialSets: ['sales'] };
const expiration = '{"expirationDate":"2099-01-01T00:00:00Z"}';
const key = ctx({ key: 'a b' });
const userKey = ctx({ id: USER_ID, key: 'a b' });

type Case = {
  name: string;
  call: () => Promise<Response>;
  method: string;
  url: string;
  body: string;
};

const CASES: Case[] = [
  { name: 'GET sets', call: () => sets.GET(), method: 'GET', url: '/api/v1/permission-sets', body: '' },
  {
    name: 'POST sets',
    call: () => sets.POST(req('POST', JSON.stringify(createSet))),
    method: 'POST',
    url: '/api/v1/permission-sets',
    body: JSON.stringify(createSet),
  },
  { name: 'GET set', call: () => setByKey.GET(req('GET'), key), method: 'GET', url: '/api/v1/permission-sets/a%20b', body: '' },
  {
    name: 'PUT set',
    call: () => setByKey.PUT(req('PUT', '{"label":"L","description":null}'), key),
    method: 'PUT',
    url: '/api/v1/permission-sets/a%20b',
    body: '{"label":"L","description":null}',
  },
  { name: 'DELETE set', call: () => setByKey.DELETE(req('DELETE'), key), method: 'DELETE', url: '/api/v1/permission-sets/a%20b', body: '' },
  {
    name: 'GET set assignments',
    call: () => setAssignments.GET(req('GET'), key),
    method: 'GET',
    url: '/api/v1/permission-sets/a%20b/assignments',
    body: '',
  },
  { name: 'GET groups', call: () => groups.GET(), method: 'GET', url: '/api/v1/permission-set-groups', body: '' },
  {
    name: 'POST groups',
    call: () => groups.POST(req('POST', JSON.stringify(createGroup))),
    method: 'POST',
    url: '/api/v1/permission-set-groups',
    body: JSON.stringify(createGroup),
  },
  { name: 'GET group', call: () => groupByKey.GET(req('GET'), key), method: 'GET', url: '/api/v1/permission-set-groups/a%20b', body: '' },
  {
    name: 'PUT group',
    call: () => groupByKey.PUT(req('PUT', '{"label":"L"}'), key),
    method: 'PUT',
    url: '/api/v1/permission-set-groups/a%20b',
    body: '{"label":"L"}',
  },
  { name: 'DELETE group', call: () => groupByKey.DELETE(req('DELETE'), key), method: 'DELETE', url: '/api/v1/permission-set-groups/a%20b', body: '' },
  {
    name: 'POST group component',
    call: () => groupComponents.POST(req('POST', '{"setKey":"sales"}'), key),
    method: 'POST',
    url: '/api/v1/permission-set-groups/a%20b/components',
    body: '{"setKey":"sales"}',
  },
  {
    name: 'DELETE group component',
    call: () => groupComponents.DELETE(req('DELETE', '{"setKey":"sales"}'), key),
    method: 'DELETE',
    url: '/api/v1/permission-set-groups/a%20b/components',
    body: '{"setKey":"sales"}',
  },
  {
    name: 'GET group assignments',
    call: () => groupAssignments.GET(req('GET'), key),
    method: 'GET',
    url: '/api/v1/permission-set-groups/a%20b/assignments',
    body: '',
  },
  { name: 'GET users', call: () => users.GET(req('GET')), method: 'GET', url: '/api/v1/users', body: '' },
  {
    name: 'POST user set grant',
    call: () => userSet.POST(req('POST', expiration), userKey),
    method: 'POST',
    url: `/api/v1/users/${USER_ID}/permission-sets/a%20b`,
    body: expiration,
  },
  {
    name: 'POST user set grant without body',
    call: () => userSet.POST(req('POST'), userKey),
    method: 'POST',
    url: `/api/v1/users/${USER_ID}/permission-sets/a%20b`,
    body: '',
  },
  {
    name: 'PATCH user set expiration',
    call: () => userSet.PATCH(req('PATCH', '{"expirationDate":null}'), userKey),
    method: 'PATCH',
    url: `/api/v1/users/${USER_ID}/permission-sets/a%20b`,
    body: '{"expirationDate":null}',
  },
  {
    name: 'DELETE user set grant',
    call: () => userSet.DELETE(req('DELETE'), userKey),
    method: 'DELETE',
    url: `/api/v1/users/${USER_ID}/permission-sets/a%20b`,
    body: '',
  },
  {
    name: 'POST user group membership',
    call: () => userGroup.POST(req('POST', expiration), userKey),
    method: 'POST',
    url: `/api/v1/users/${USER_ID}/permission-set-groups/a%20b`,
    body: expiration,
  },
  {
    name: 'PATCH user group expiration',
    call: () => userGroup.PATCH(req('PATCH', expiration), userKey),
    method: 'PATCH',
    url: `/api/v1/users/${USER_ID}/permission-set-groups/a%20b`,
    body: expiration,
  },
  {
    name: 'DELETE user group membership',
    call: () => userGroup.DELETE(req('DELETE'), userKey),
    method: 'DELETE',
    url: `/api/v1/users/${USER_ID}/permission-set-groups/a%20b`,
    body: '',
  },
];

describe('setup permissions BFF -> Rust /api/v1', () => {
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
    expect(await res.json()).toEqual({ error: 'Tu sesión venció. Iniciá sesión de nuevo.' });
    expect(stub.requests).toHaveLength(0);
  });

  it.each(CASES)('$name answers 401 for a forged token and never calls the backend', async (c) => {
    jar.session = jwt.sign({ sub: USER_ID }, 'another-secret');
    const res = await c.call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Tu sesión venció. Iniciá sesión de nuevo.' });
    expect(stub.requests).toHaveLength(0);
  });

  it.each(CASES)('$name answers 403 without setup:manage and never calls the route', async (c) => {
    me.reply = { status: 200, body: JSON.stringify(meBody(['orders:read'])) };
    const res = await c.call();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'No tenés permiso para administrar la configuración.' });
    expect(upstream()).toHaveLength(0);
  });

  it.each(CASES)('$name answers 503 when /me fails and never calls the route', async (c) => {
    me.reply = { status: 500, body: '{}' };
    const res = await c.call();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'No se pudo verificar tu sesión. Intentá de nuevo.' });
    expect(upstream()).toHaveLength(0);
  });

  it('answers 503 when /me is malformed (fail closed)', async () => {
    me.reply = { status: 200, body: '{"user":{"displayName":"Ana"}}' };
    const res = await users.GET(req('GET'));
    expect(res.status).toBe(503);
    expect(upstream()).toHaveLength(0);
  });

  it('answers 401 when /me rejects the session and never calls the route', async () => {
    me.reply = { status: 401, body: '{}' };
    const res = await users.GET(req('GET'));
    expect(res.status).toBe(401);
    expect(upstream()).toHaveLength(0);
  });

  it('relays typeshare payloads untouched (users by email, assignments, groups)', async () => {
    await stub.close();
    stub = await startStub((r) => {
      if (r.url === '/api/v1/users') return { body: JSON.stringify(usersPayload) };
      if (r.url.endsWith('/assignments')) return { body: JSON.stringify(assignmentsPayload) };
      if (r.url === '/api/v1/permission-set-groups') return { body: JSON.stringify({ groups: [aGroup] }) };
      return { body: JSON.stringify(aSet) };
    });
    process.env.BACK_URL = stub.url;
    expect(await (await users.GET(req('GET'))).json()).toEqual(usersPayload);
    expect(await (await setAssignments.GET(req('GET'), ctx({ key: 'sales' }))).json()).toEqual(
      assignmentsPayload,
    );
    expect(await (await groups.GET()).json()).toEqual({ groups: [aGroup] });
    expect(await (await setByKey.GET(req('GET'), ctx({ key: 'sales' }))).json()).toEqual(aSet);
  });

  it('passes the backend 403 (no setup:manage) and problem+json errors through', async () => {
    await stub.close();
    stub = await startStub({
      status: 403,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Forbidden', status: 403, detail: 'setup:manage required', code: 'FORBIDDEN' }),
    });
    process.env.BACK_URL = stub.url;
    const res = await users.GET(req('GET'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ message: 'No tenés permisos para realizar esta acción.', code: 'FORBIDDEN' });
  });

  it('keeps the 204 of an unassign empty', async () => {
    const res = await userSet.DELETE(req('DELETE'), userKey);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });
});
