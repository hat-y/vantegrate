// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@vantegrate/api-types';
import { startStubBackend, type StubReply, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined),
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as route from '../[[...path]]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
const ME_URL = '/api/v1/auth/me';
let permissions = ['setup:manage'];
const me = () => ({
  status: 200,
  body: JSON.stringify({
    user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
    modules: [],
  } satisfies MeResponse),
});
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

async function up(inner: (r: StubRequest) => StubReply = () => ({ body: '{}' })) {
  stub = await startStubBackend((r) => (r.url === ME_URL ? me() : inner(r)));
  process.env.BACK_URL = stub.url;
}

const call = (method: 'GET' | 'PUT' | 'DELETE', tail: string, body?: string) => {
  const url = new URL(`http://localhost:3000/api/setup/ai-usage${tail}`);
  const path = url.pathname.split('/').slice(4);
  return route[method](new Request(url, { method, body }) as never, { params: Promise.resolve({ path }) });
};

beforeEach(() => {
  permissions = ['setup:manage'];
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  await stub.close();
});

describe('/api/setup/ai-usage', () => {
  it('relays the company month and one application month', async () => {
    await up();
    expect((await call('GET', '')).status).toBe(200);
    expect((await call('GET', '?app=sellium')).status).toBe(200);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/ai-usage',
      'GET /api/v1/admin/ai-usage?app=sellium',
    ]);
  });

  it('relays saving and removing a cap, the 204 included', async () => {
    await up((r) => (r.method === 'DELETE' ? { status: 204, body: '' } : { body: '{"capCents":100}' }));
    expect((await call('PUT', '/caps/general', '{"capCents":100}')).status).toBe(200);
    expect((await call('DELETE', '/caps/arconte')).status).toBe(204);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'PUT /api/v1/admin/ai-usage/caps/general',
      'DELETE /api/v1/admin/ai-usage/caps/arconte',
    ]);
  });

  it('widens nothing: other paths, methods and query values stay here', async () => {
    await up();
    expect((await call('GET', '/caps/general')).status).toBe(405);
    expect((await call('PUT', '')).status).toBe(405);
    expect((await call('PUT', '/caps/otro')).status).toBe(404);
    expect((await call('GET', '/settings')).status).toBe(404);
    // Never the company's figures in answer to an application nobody knows.
    expect((await call('GET', '?app=otra')).status).toBe(404);
    expect((await call('GET', '?x=1')).status).toBe(200);
    expect(upstream().map((r) => r.url)).toEqual(['/api/v1/admin/ai-usage']);
  });

  it('asks for a session with setup:manage before calling the server', async () => {
    permissions = [];
    await up();
    expect((await call('GET', '')).status).toBe(403);
    jar.session = undefined;
    expect((await call('PUT', '/caps/general', '{}')).status).toBe(401);
    expect(upstream()).toHaveLength(0);
  });
});
