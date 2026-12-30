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

import * as cases from '../route';
import * as one from '../[id]/route';
import { GET as file } from '../[id]/file/route';
import { GET as fiscalCode } from '../[id]/fiscal-code/route';
import { POST as remove } from '../delete/route';
import { GET as documents } from '../documents/route';
import { POST as fromDocuments } from '../from-documents/route';
import { POST as group } from '../group/route';
import { POST as restore } from '../restore/route';

const BODY = '{"ids":["1"]}';
const req = (path: string, method = 'GET') =>
  new NextRequest(`http://acme.localhost:3000/api/setup/lab/cases${path}`, {
    method,
    body: method === 'GET' ? undefined : BODY,
  });
const ctx = { params: Promise.resolve({ id: 'c 1' }) };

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
const upstream = () => stub.requests.filter((r) => r.url !== '/api/v1/auth/me').map((r) => [r.method, r.url, r.body]);
const all = () => [
  cases.GET(req('?deleted=true')),
  cases.POST(req('', 'POST')),
  one.GET(req('/c'), ctx),
  one.PATCH(req('/c', 'PATCH'), ctx),
  documents(req('/documents?q=norte')),
  fromDocuments(req('/from-documents', 'POST')),
  group(req('/group', 'POST')),
  remove(req('/delete', 'POST')),
  restore(req('/restore', 'POST')),
  file(req('/c/file'), ctx),
  fiscalCode(req('/c/fiscal-code'), ctx),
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
  const base = '/api/v1/admin/lab/cases';
  expect(upstream().sort()).toEqual(
    [
      ['GET', `${base}?deleted=true`, ''],
      ['POST', base, BODY],
      ['GET', `${base}/c%201`, ''],
      ['PATCH', `${base}/c%201`, BODY],
      ['GET', `${base}/documents?q=norte`, ''],
      ['POST', `${base}/from-documents`, BODY],
      ['POST', `${base}/group`, BODY],
      ['POST', `${base}/delete`, BODY],
      ['POST', `${base}/restore`, BODY],
      ['GET', `${base}/c%201/file`, ''],
      ['GET', `${base}/c%201/fiscal-code`, ''],
    ].sort(),
  );
});

it('gives the file with its type, and a sentence when it cannot', async () => {
  await start(['setup:manage'], {
    status: 200,
    body: '%PDF-',
    headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline' },
  });
  const ok = await file(req('/c/file'), ctx);
  expect([ok.headers.get('Content-Type'), ok.headers.get('Content-Disposition'), await ok.text()]).toEqual([
    'application/pdf',
    'inline',
    '%PDF-',
  ]);
  await stub.close();
  await start(['setup:manage'], {
    status: 404,
    headers: { 'content-type': 'application/problem+json' },
    body: '{"detail":"Ese caso no existe."}',
  });
  const gone = await file(req('/c/file'), ctx);
  expect([gone.status, await gone.text()]).toEqual([404, 'Ese caso no existe.']);
});

it('asks nothing without setup:manage', async () => {
  await start([], { status: 200, body: BODY });
  for (const call of all()) expect((await call).status).toBe(403);
  expect(upstream()).toEqual([]);
});
