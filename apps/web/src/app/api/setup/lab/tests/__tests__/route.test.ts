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

import * as tests from '../route';
import { POST as estimate } from '../estimate/route';
import { GET as one } from '../[id]/route';
import { POST as stop } from '../[id]/stop/route';
import { GET as invoice } from '../[id]/cases/[caseId]/route';

const BODY = '{"model":"m","group":"reserved","maxCostCents":500}';
const req = (path: string, method = 'GET') =>
  new NextRequest(`http://acme.localhost:3000/api/setup/lab/tests${path}`, {
    method,
    body: method === 'GET' ? undefined : BODY,
  });
const ctx = { params: Promise.resolve({ id: 't 1', caseId: 'c 2' }) };

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[]) {
  stub = await startStubBackend((r) =>
    r.url === '/api/v1/auth/me'
      ? {
          status: 200,
          body: JSON.stringify({ user: { email: 'a@b.c', role_key: 'x', displayName: 'A', permissions }, modules: [] }),
        }
      : { status: 409, body: '{"code":"LAB_TEST_RUNNING"}' },
  );
  process.env.BACK_URL = stub.url;
}
const upstream = () => stub.requests.filter((r) => r.url !== '/api/v1/auth/me').map((r) => [r.method, r.url, r.body]);
const all = () => [
  tests.GET(),
  tests.POST(req('', 'POST')),
  estimate(req('/estimate', 'POST')),
  one(req('/t'), ctx),
  stop(req('/t/stop', 'POST'), ctx),
  invoice(req('/t/cases/c'), ctx),
];

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 600 });
});
afterEach(async () => {
  await stub?.close();
});

it('passes each call to its route of the API and relays the answer', async () => {
  await start(['setup:manage']);
  const answers = await Promise.all(all());
  expect(answers.map((a) => a.status)).toEqual([409, 409, 409, 409, 409, 409]);
  const base = '/api/v1/admin/lab/tests';
  expect(upstream().sort()).toEqual(
    [
      ['GET', base, ''],
      ['POST', base, BODY],
      ['POST', `${base}/estimate`, BODY],
      ['GET', `${base}/t%201`, ''],
      ['POST', `${base}/t%201/stop`, ''],
      ['GET', `${base}/t%201/cases/c%202`, ''],
    ].sort(),
  );
});

it('reaches the API for nobody without the permission', async () => {
  await start([]);
  const answers = await Promise.all(all());
  expect(answers.map((a) => a.status)).toEqual([403, 403, 403, 403, 403, 403]);
  expect(upstream()).toEqual([]);
});
