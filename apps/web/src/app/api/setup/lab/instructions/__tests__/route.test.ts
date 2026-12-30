// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

import { POST as read } from '../../arconte/read/route';
import * as versions from '../route';
import * as one from '../[id]/route';
import { POST as remove } from '../[id]/delete/route';
import { POST as restore } from '../[id]/restore/route';

const BODY = '{"name":"A","rules":"- b"}';
const req = (path: string, method = 'GET', body = BODY) =>
  new NextRequest(`http://acme.localhost:3000/api/setup/lab/${path}`, {
    method,
    body: method === 'GET' ? undefined : body,
  });
const ctx = { params: Promise.resolve({ id: 'v 1' }) };

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[]) {
  stub = await startStubBackend((r) =>
    r.url === '/api/v1/auth/me'
      ? {
          status: 200,
          body: JSON.stringify({ user: { email: 'a@b.c', role_key: 'x', displayName: 'A', permissions }, modules: [] }),
        }
      : { status: 200, body: BODY },
  );
  process.env.BACK_URL = stub.url;
}
const upstream = () => stub.requests.filter((r) => r.url !== '/api/v1/auth/me');
const all = () => [
  versions.GET(req('instructions?deleted=true')),
  versions.POST(req('instructions', 'POST')),
  one.GET(req('instructions/v'), ctx),
  one.PUT(req('instructions/v', 'PUT'), ctx),
  remove(req('instructions/v/delete', 'POST', '{}'), ctx),
  restore(req('instructions/v/restore', 'POST', '{}'), ctx),
];

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 600 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub?.close();
});

it('relays each route with its method, query and body', async () => {
  await start(['setup:manage']);
  for (const call of all()) expect((await call).status).toBe(200);
  const base = '/api/v1/admin/lab/instructions';
  expect(upstream().map((r) => [r.method, r.url, r.body]).sort()).toEqual(
    [
      ['GET', `${base}?deleted=true`, ''],
      ['POST', base, BODY],
      ['GET', `${base}/v%201`, ''],
      ['PUT', `${base}/v%201`, BODY],
      ['POST', `${base}/v%201/delete`, '{}'],
      ['POST', `${base}/v%201/restore`, '{}'],
    ].sort(),
  );
});

it('relays a reading with the largest file and the longest rules, within the body limit', async () => {
  const body = JSON.stringify({
    base64: Buffer.alloc(4 * 1024 * 1024).toString('base64'),
    rules: 'ñ'.repeat(20_000),
    compare: true,
  });
  await start(['setup:manage']);
  expect((await read(req('arconte/read', 'POST', body))).status).toBe(200);
  expect(upstream()[0].body).toBe(body);
  // Next cuts a body over this before the route sees it.
  const config = readFileSync(join(__dirname, '../../../../../../../next.config.ts'), 'utf8');
  const megabytes = Number(/proxyClientMaxBodySize:\s*"(\d+)mb"/.exec(config)?.[1]);
  expect(megabytes * 1024 * 1024).toBeGreaterThan(Buffer.byteLength(body));
});

it('asks nothing without setup:manage', async () => {
  await start([]);
  for (const call of all()) expect((await call).status).toBe(403);
  expect(upstream()).toEqual([]);
});
