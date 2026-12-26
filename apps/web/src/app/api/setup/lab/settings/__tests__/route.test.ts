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

import { GET, PUT } from '../route';

const BODY = '{"monthlyCapCents":4000,"warnAtPercent":80,"credential":null}';
const put = () => PUT(new NextRequest('http://acme.localhost:3000/api/setup/lab/settings', { method: 'PUT', body: BODY }));

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[], answer: { status: number; body: string }) {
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
const upstream = () => stub.requests.filter((r) => r.url !== '/api/v1/auth/me').map((r) => [r.method, r.url, r.body]);

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 600 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub?.close();
});

it('relays the settings, what is saved and the refusal of the server', async () => {
  await start(['setup:manage'], { status: 200, body: BODY });
  expect(await (await GET()).json()).toEqual(JSON.parse(BODY));
  expect(await (await put()).json()).toEqual(JSON.parse(BODY));
  expect(upstream()).toEqual([
    ['GET', '/api/v1/admin/lab/settings', ''],
    ['PUT', '/api/v1/admin/lab/settings', BODY],
  ]);
  await stub.close();
  await start(['setup:manage'], { status: 403, body: '{"code":"FORBIDDEN"}' });
  expect((await put()).status).toBe(403);
});

it('asks nothing without setup:manage', async () => {
  await start([], { status: 200, body: BODY });
  expect([(await GET()).status, (await put()).status]).toEqual([403, 403]);
  expect(upstream()).toEqual([]);
});
