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

import * as reviews from '../route';
import { GET as one } from '../[id]/route';
import { POST as confirm } from '../[id]/confirm/route';
import { GET as file } from '../[id]/file/route';
import { GET as fiscalCode } from '../[id]/fiscal-code/route';
import { POST as readAgain } from '../[id]/read/route';
import { POST as remove } from '../delete/route';
import { POST as restore } from '../restore/route';

const BODY = '{"ids":["1"]}';
const req = (path: string, method = 'GET', body = BODY) =>
  new NextRequest(`http://acme.localhost:3000/api/setup/lab/cases/reviews${path}`, {
    method,
    body: method === 'GET' ? undefined : body,
  });
const ctx = { params: Promise.resolve({ id: 'r 1' }) };

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[], answer: { status: number; body: string; headers?: Record<string, string> }) {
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
const all = () => [
  reviews.GET(req('?state=reading')),
  reviews.POST(req('', 'POST')),
  one(req('/r'), ctx),
  confirm(req('/r/confirm', 'POST'), ctx),
  readAgain(req('/r/read', 'POST'), ctx),
  remove(req('/delete', 'POST')),
  restore(req('/restore', 'POST')),
  file(req('/r/file'), ctx),
  fiscalCode(req('/r/fiscal-code'), ctx),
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
  await start(['setup:manage'], { status: 200, body: BODY });
  for (const call of all()) expect((await call).status).toBe(200);
  const base = '/api/v1/admin/lab/cases/reviews';
  expect(upstream().map((r) => [r.method, r.url, r.body]).sort()).toEqual(
    [
      ['GET', `${base}?state=reading`, ''],
      ['POST', base, BODY],
      ['GET', `${base}/r%201`, ''],
      ['POST', `${base}/r%201/confirm`, BODY],
      ['POST', `${base}/r%201/read`, ''],
      ['POST', `${base}/delete`, BODY],
      ['POST', `${base}/restore`, BODY],
      ['GET', `${base}/r%201/file`, ''],
      ['GET', `${base}/r%201/fiscal-code`, ''],
    ].sort(),
  );
});

it('relays the upload of the largest file allowed, whole, within the body limit', async () => {
  const body = JSON.stringify({ base64: Buffer.alloc(4 * 1024 * 1024).toString('base64'), fileName: 'f.pdf' });
  await start(['setup:manage'], { status: 201, body: '{}' });
  expect((await reviews.POST(req('', 'POST', body))).status).toBe(201);
  expect(upstream()[0].body.length).toBe(body.length);
  expect(upstream()[0].body).toBe(body);
  // Next cuts a body over this before the route sees it.
  const config = readFileSync(join(__dirname, '../../../../../../../../next.config.ts'), 'utf8');
  const megabytes = Number(/proxyClientMaxBodySize:\s*"(\d+)mb"/.exec(config)?.[1]);
  expect(megabytes * 1024 * 1024).toBeGreaterThan(body.length);
});

it('gives the file with its type, and a sentence when it cannot', async () => {
  await start(['setup:manage'], { status: 200, body: '%PDF-', headers: { 'content-type': 'application/pdf' } });
  const ok = await file(req('/r/file'), ctx);
  expect([ok.headers.get('Content-Type'), await ok.text()]).toEqual(['application/pdf', '%PDF-']);
  await stub.close();
  await start(['setup:manage'], {
    status: 404,
    headers: { 'content-type': 'application/problem+json' },
    body: '{"detail":"El caso por revisar no existe."}',
  });
  const gone = await file(req('/r/file'), ctx);
  expect([gone.status, await gone.text()]).toEqual([404, 'El caso por revisar no existe.']);
});

it('asks nothing without setup:manage', async () => {
  await start([], { status: 200, body: BODY });
  for (const call of all()) expect((await call).status).toBe(403);
  expect(upstream()).toEqual([]);
});
