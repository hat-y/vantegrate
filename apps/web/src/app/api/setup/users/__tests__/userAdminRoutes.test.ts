// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@vantegrate/api-types';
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

import * as deactivate from '../[id]/deactivate/route';
import * as reactivate from '../[id]/reactivate/route';
import * as revokeSessions from '../[id]/sessions/revoke/route';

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
  inner = () => ({ status: 200, body: '{}' });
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

const TARGET = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a99';
const routes = [
  { name: 'deactivate', route: deactivate, back: 'deactivate', ok: { id: TARGET, isActive: false, changed: true } },
  { name: 'reactivate', route: reactivate, back: 'reactivate', ok: { id: TARGET, isActive: true, changed: true } },
  { name: 'sessions/revoke', route: revokeSessions, back: 'sessions/revoke', ok: { revoked: 2 } },
];

describe.each(routes)('POST /api/setup/users/{id}/$name', ({ route, back, ok }) => {
  const call = () =>
    route.POST(new Request('http://localhost:3000/x', { method: 'POST' }) as never, {
      params: Promise.resolve({ id: TARGET }),
    });

  it('forwards to the admin route with the session and the tenant Host and relays the 200', async () => {
    inner = () => ({ status: 200, body: JSON.stringify(ok) });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok);
    const [sent] = upstream();
    expect(sent.url).toBe(`/api/v1/admin/users/${TARGET}/${back}`);
    expect(sent.method).toBe('POST');
    expect(sent.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(sent.headers.host).toBe('acme.localhost:3000');
  });

  it('relays the backend problem with its code', async () => {
    for (const [status, code] of [
      [409, 'CANNOT_DEACTIVATE_SELF'],
      [409, 'LAST_SETUP_MANAGER'],
      [404, 'USER_NOT_FOUND'],
    ] as const) {
      inner = () => ({
        status,
        headers: { 'content-type': 'application/problem+json' },
        body: JSON.stringify({ title: 't', status, detail: 'x', code }),
      });
      const res = await call();
      expect(res.status).toBe(status);
      expect(((await res.json()) as { code: string }).code).toBe(code);
    }
  });

  it('needs a session and setup:manage: nothing reaches the backend otherwise', async () => {
    jar.session = undefined;
    expect((await call()).status).toBe(401);
    jar.session = SESSION;
    me.permissions = ['orders:read'];
    expect((await call()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('encodes the id so it cannot change the upstream path', async () => {
    const res = await route.POST(new Request('http://localhost:3000/x', { method: 'POST' }) as never, {
      params: Promise.resolve({ id: '../x' }),
    });
    expect(res.status).toBe(200);
    expect(upstream()[0].url).toBe(`/api/v1/admin/users/..%2Fx/${back}`);
  });
});

import * as changeEmail from '../[id]/email/route';

describe('POST /api/setup/users/{id}/email', () => {
  const call = (body = '{"email":"nuevo@acme.test"}') =>
    changeEmail.POST(
      new Request('http://localhost:3000/x', { method: 'POST', body }) as never,
      { params: Promise.resolve({ id: TARGET }) },
    );

  it('forwards the body to the admin route with the session and the tenant Host and relays the 202', async () => {
    const ok = { newEmail: 'nuevo@acme.test', expiresAt: '2026-12-16T00:00:00Z' };
    inner = () => ({ status: 202, body: JSON.stringify(ok) });
    const res = await call();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(ok);
    const [sent] = upstream();
    expect(sent.url).toBe(`/api/v1/admin/users/${TARGET}/email`);
    expect(sent.method).toBe('POST');
    expect(sent.body).toBe('{"email":"nuevo@acme.test"}');
    expect(sent.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(sent.headers.host).toBe('acme.localhost:3000');
  });

  it('relays the backend problem with its code', async () => {
    for (const [status, code] of [
      [409, 'EMAIL_IN_USE'],
      [409, 'USER_INACTIVE'],
      [404, 'USER_NOT_FOUND'],
      [503, 'EMAIL_NOT_SENT'],
      [400, 'VALIDATION_ERROR'],
    ] as const) {
      inner = () => ({
        status,
        headers: { 'content-type': 'application/problem+json' },
        body: JSON.stringify({ title: 't', status, detail: 'x', code }),
      });
      const res = await call();
      expect(res.status).toBe(status);
      expect(((await res.json()) as { code: string }).code).toBe(code);
    }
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
