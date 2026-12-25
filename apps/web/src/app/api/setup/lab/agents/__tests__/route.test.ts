// @vitest-environment node
import jwt from 'jsonwebtoken';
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

import { GET } from '../route';

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 600 });
});
let stub: Awaited<ReturnType<typeof startStubBackend>>;
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub?.close();
});

async function ask(permissions: string[], answer: { status: number; body: string }) {
  stub = await startStubBackend((r) =>
    r.url === '/api/v1/auth/me'
      ? {
          status: 200,
          body: JSON.stringify({ user: { email: 'a@b.c', role_key: 'x', displayName: 'A', permissions }, modules: [] }),
        }
      : answer,
  );
  process.env.BACK_URL = stub.url;
  const res = await GET();
  return { res, upstream: stub.requests.map((r) => r.url).filter((u) => u !== '/api/v1/auth/me') };
}

it('relays the agents, and the refusal of the server', async () => {
  const listed = await ask(['setup:manage'], { status: 200, body: '[{"key":"vantios","models":[]}]' });
  expect(await listed.res.json()).toEqual([{ key: 'vantios', models: [] }]);
  expect(listed.upstream).toEqual(['/api/v1/admin/lab/agents']);
  await stub.close();
  const refused = await ask(['setup:manage'], { status: 403, body: '{"code":"FORBIDDEN"}' });
  expect(refused.res.status).toBe(403);
});

it('asks nothing without setup:manage', async () => {
  const { res, upstream } = await ask([], { status: 200, body: '[]' });
  expect(res.status).toBe(403);
  expect(upstream).toEqual([]);
});
