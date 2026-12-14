// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InviteUserRequest, MeResponse } from '@vantegrate/api-types';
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

import * as users from '../users/route';
import * as passwordLink from '../users/[id]/password-link/route';
import * as displayName from '../users/[id]/display-name/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
const ME_URL = '/api/v1/auth/me';
const me = vi.hoisted(() => ({ permissions: ['setup:manage'] as string[] }));
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

let inner: (r: StubRequest) => StubReply;
const USER_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const SESSION = jwt.sign({ sub: USER_ID, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = SESSION;
  me.permissions = ['setup:manage'];
  inner = () => ({ status: 201, body: '{}' });
  stub = await startStubBackend((r) =>
    r.url === ME_URL ? { status: 200, body: JSON.stringify(meBody(me.permissions)) } : inner(r),
  );
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub.close();
});

const invite = (body: InviteUserRequest) =>
  new Request('http://localhost:3000/api/setup/users', { method: 'POST', body: JSON.stringify(body) });

describe('POST /api/setup/users (invite)', () => {
  it('forwards the body, the session and the tenant Host to /api/v1/admin/users and relays the 201', async () => {
    inner = () => ({ status: 201, body: JSON.stringify({ id: USER_ID, email: 'c@acme.test' }) });
    const res = await users.POST(invite({ name: 'Carla', email: 'c@acme.test', permissionSetKeys: ['ventas'] }) as never);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: USER_ID, email: 'c@acme.test' });
    const [call] = upstream();
    expect(call.url).toBe('/api/v1/admin/users');
    expect(call.method).toBe('POST');
    expect(call.headers.host).toBe('acme.localhost:3000');
    expect(call.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(JSON.parse(call.body)).toEqual({ name: 'Carla', email: 'c@acme.test', permissionSetKeys: ['ventas'] });
  });

  it('relays 503 EMAIL_NOT_SENT and 409 with their codes', async () => {
    inner = () => ({
      status: 503,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 't', status: 503, detail: 'saved, but the email could not be sent', code: 'EMAIL_NOT_SENT' }),
    });
    let res = await users.POST(invite({ name: 'C', email: 'c@acme.test' }) as never);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe('EMAIL_NOT_SENT');
    inner = () => ({
      status: 409,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 't', status: 409, detail: 'exists', code: 'CONFLICT' }),
    });
    res = await users.POST(invite({ name: 'C', email: 'c@acme.test' }) as never);
    expect(res.status).toBe(409);
  });

  it('needs a session and setup:manage: nothing reaches the backend otherwise', async () => {
    jar.session = undefined;
    expect((await users.POST(invite({ name: 'C', email: 'c@acme.test' }) as never)).status).toBe(401);
    jar.session = SESSION;
    me.permissions = ['orders:read'];
    const res = await users.POST(invite({ name: 'C', email: 'c@acme.test' }) as never);
    expect(res.status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('GET still lists the assignable users', async () => {
    inner = () => ({ status: 200, body: JSON.stringify({ users: [] }) });
    const res = await users.GET({} as never);
    expect(res.status).toBe(200);
    expect(upstream()[0].url).toBe('/api/v1/users');
  });
});

describe('POST /api/setup/users/{id}/password-link', () => {
  const call = () =>
    passwordLink.POST(new Request('http://localhost:3000/x', { method: 'POST' }) as never, {
      params: Promise.resolve({ id: USER_ID }),
    });

  it('forwards to the admin route with the session and relays 202 {purpose}', async () => {
    inner = () => ({ status: 202, body: JSON.stringify({ purpose: 'invite', expiresAt: 'x' }) });
    const res = await call();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ purpose: 'invite', expiresAt: 'x' });
    const [sent] = upstream();
    expect(sent.url).toBe(`/api/v1/admin/users/${USER_ID}/password-link`);
    expect(sent.method).toBe('POST');
    expect(sent.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(sent.headers.host).toBe('acme.localhost:3000');
  });

  it('relays USER_INACTIVE 409', async () => {
    inner = () => ({
      status: 409,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 't', status: 409, detail: 'inactive', code: 'USER_INACTIVE' }),
    });
    const res = await call();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('USER_INACTIVE');
  });

  it('without a session nothing is sent', async () => {
    jar.session = undefined;
    expect((await call()).status).toBe(401);
    expect(upstream()).toHaveLength(0);
  });
});

describe('PUT /api/setup/users/{id}/display-name', () => {
  const call = (body: unknown = { displayName: ' Ana ' }) =>
    displayName.PUT(
      new Request('http://localhost:3000/x', { method: 'PUT', body: JSON.stringify(body) }) as never,
      { params: Promise.resolve({ id: USER_ID }) },
    );

  it('forwards the body to the admin route with the session and relays the 200', async () => {
    inner = () => ({ status: 200, body: JSON.stringify({ displayName: 'Ana' }) });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: 'Ana' });
    const [sent] = upstream();
    expect(sent.url).toBe(`/api/v1/admin/users/${USER_ID}/display-name`);
    expect(sent.method).toBe('PUT');
    expect(sent.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(sent.headers.host).toBe('acme.localhost:3000');
    expect(JSON.parse(sent.body)).toEqual({ displayName: ' Ana ' });
  });

  it('relays USER_NOT_FOUND 404', async () => {
    inner = () => ({
      status: 404,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 't', status: 404, detail: 'gone', code: 'USER_NOT_FOUND' }),
    });
    const res = await call();
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('USER_NOT_FOUND');
  });

  it('needs a session and setup:manage: nothing reaches the backend otherwise', async () => {
    jar.session = undefined;
    expect((await call()).status).toBe(401);
    jar.session = SESSION;
    me.permissions = ['orders:read'];
    expect((await call()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });
});
