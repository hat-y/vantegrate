// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@vantegrate/api-types';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as invitation from '../[id]/invitation/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
const ME_URL = '/api/v1/auth/me';
const me = vi.hoisted(() => ({ permissions: ['setup:manage'] as string[] }));
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const upstream = (): StubRequest[] => stub.requests.filter((r) => r.url !== ME_URL);
const TARGET = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a99';
const SESSION = jwt.sign({ sub: TARGET, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = SESSION;
  me.permissions = ['setup:manage'];
  stub = await startStubBackend((r) =>
    r.url === ME_URL
      ? { status: 200, body: JSON.stringify(meBody(me.permissions)) }
      : { status: 200, body: JSON.stringify({ state: 'pending' }) },
  );
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub.close();
});

const call = (id = TARGET) =>
  invitation.GET(new Request('http://localhost:3000/x') as never, { params: Promise.resolve({ id }) });

describe('GET /api/setup/users/{id}/invitation', () => {
  it('forwards to the admin route with the session and the tenant Host and relays the state', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: 'pending' });
    const [sent] = upstream();
    expect(sent.url).toBe(`/api/v1/admin/users/${TARGET}/invitation`);
    expect(sent.method).toBe('GET');
    expect(sent.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(sent.headers.host).toBe('acme.localhost:3000');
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
    await call('../x');
    expect(upstream()[0].url).toBe('/api/v1/admin/users/..%2Fx/invitation');
  });
});
