// @vitest-environment node
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (n === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined),
  }),
  headers: async () => new Headers({ host: 'acme.localhost:3000' }),
}));

import { POST } from '../route';

const BODY = '{"testId":"t"}';
const req = () =>
  new NextRequest('http://acme.localhost:3000/api/setup/lab/publications', { method: 'POST', body: BODY });

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[], answer = { status: 201, body: '{"originals":false}' }) {
  stub = await startStubBackend((r) =>
    r.url === '/api/v1/auth/me'
      ? {
          status: 200,
          body: JSON.stringify({ user: { email: 'a@b.c', role_key: 'x', displayName: 'A', permissions }, modules: [] }),
        }
      : answer,
  );
  process.env.BACK_URL = stub.url;
}
const upstream = () => stub.requests.filter((r) => r.url !== '/api/v1/auth/me');

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 600 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub?.close();
});

it('relays the publication and its answer', async () => {
  await start(['setup:manage']);
  const res = await POST(req());
  expect(res.status).toBe(201);
  expect(await res.text()).toBe('{"originals":false}');
  expect(upstream().map((r) => [r.method, r.url, r.body])).toEqual([['POST', '/api/v1/admin/lab/publications', BODY]]);
});

it('relays why it was refused', async () => {
  await start(['setup:manage'], { status: 409, body: '{"code":"LAB_PUBLISH_NOT_BETTER"}' });
  const res = await POST(req());
  expect(res.status).toBe(409);
  expect((await res.json()).code).toBe('LAB_PUBLISH_NOT_BETTER');
});

it('asks nothing without setup:manage', async () => {
  await start([]);
  expect((await POST(req())).status).toBe(403);
  expect(upstream()).toEqual([]);
});
