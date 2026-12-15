// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubReply, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';
import { req, setCookies } from '../../../auth/__tests__/helpers';

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined),
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import { POST } from '../[id]/login-as/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let permissions: string[];
let loginAs: StubReply;
const ME_URL = '/api/v1/auth/me';
const TARGET = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a99';
const ADMIN = jwt.sign({ sub: 'admin', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
const COOKIE = `vantegrate_session=${ADMIN}; vantegrate_refresh=admin-refresh`;
const ctx = { params: Promise.resolve({ id: TARGET }) };
const upstream = () => stub.requests.filter((r: StubRequest) => r.url !== ME_URL);

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = ADMIN;
  permissions = ['setup:manage', 'tool.login-as:execute'];
  loginAs = { status: 200, body: JSON.stringify({ accessToken: 'view-token', expiresIn: 900, sessionId: 's1' }) };
  stub = await startStubBackend((r) =>
    r.url === ME_URL
      ? {
          status: 200,
          body: JSON.stringify({
            user: { email: 'a@acme.test', displayName: 'Ana', permissions, mustChangePassword: false },
            modules: [],
          }),
        }
      : loginAs,
  );
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub.close();
});

const call = (cookie = COOKIE) => POST(req(`/api/setup/users/${TARGET}/login-as`, { method: 'POST', cookie }) as never, ctx);

describe('POST /api/setup/users/{id}/login-as', () => {
  it('stashes the admin cookies and swaps in the view token', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, expiresIn: 900 });
    const c = setCookies(res);
    expect(c.vantegrate_admin_session).toMatchObject({ value: ADMIN, httpOnly: true });
    expect(c.vantegrate_admin_refresh).toMatchObject({ value: 'admin-refresh', httpOnly: true });
    expect(c.vantegrate_session).toMatchObject({ value: 'view-token', httpOnly: true });
    expect(c.vantegrate_refresh).toMatchObject({ value: '', maxAge: 0 });
    expect(c.vantegrate_login_as).toMatchObject({ value: TARGET, httpOnly: true });
    const [u] = upstream();
    expect(u.url).toBe(`/api/v1/admin/users/${TARGET}/login-as`);
    expect(u.method).toBe('POST');
    expect(u.headers.cookie).toBe(`vantegrate_session=${ADMIN}`);
  });

  it('a backend refusal is relayed and no cookie changes', async () => {
    loginAs = {
      status: 409,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'c', status: 409, detail: 'No se puede ver como otra persona administradora', code: 'CONFLICT' }),
    };
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'CONFLICT' });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('without setup:manage: 403, backend not called', async () => {
    permissions = ['tool.login-as:execute'];
    const res = await call();
    expect(res.status).toBe(403);
    expect(upstream()).toEqual([]);
  });

  it('already in a view: 409, backend not called', async () => {
    const res = await call(`${COOKIE}; vantegrate_login_as=${TARGET}`);
    expect(res.status).toBe(409);
    expect(upstream()).toEqual([]);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('an unusable body from the backend changes no cookie', async () => {
    loginAs = { status: 200, body: '{}' };
    const res = await call();
    expect(res.status).toBe(502);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});
