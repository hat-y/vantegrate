// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startStubBackend,
  type StubReply,
  type StubRequest,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as list from '../external-credentials/route';
import * as one from '../external-credentials/[provider]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const me = vi.hoisted(() => ({ reply: undefined as undefined | { status: number; body: string } }));
const meBody = (permissions: string[]) =>
  JSON.stringify({
    user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
    modules: [],
  });
const asAdmin = () => ({ status: 200, body: meBody(['setup:manage']) });

const startStub = (inner: StubReply | ((r: StubRequest) => StubReply)) =>
  startStubBackend((r) => {
    if (r.url === ME_URL) return me.reply ?? asAdmin();
    return typeof inner === 'function' ? inner(r) : inner;
  });
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const SECRET = 'sk-or-v1-SUPER-SECRET-VALUE-1234';
const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/external-credentials', { method, body }) as never;
const ctx = (provider: string) => ({ params: Promise.resolve({ provider }) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStub({ body: '{}' });
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  vi.restoreAllMocks();
  await stub.close();
});

const PUT_BODY = JSON.stringify({ secret: SECRET, label: 'Clisa' });
const CASES = [
  { name: 'GET list', call: () => list.GET(), method: 'GET', url: '/api/v1/admin/external-credentials', body: '' },
  {
    name: 'PUT provider',
    call: () => one.PUT(req('PUT', PUT_BODY), ctx('openrouter')),
    method: 'PUT',
    url: '/api/v1/admin/external-credentials/openrouter',
    body: PUT_BODY,
  },
  {
    name: 'DELETE provider',
    call: () => one.DELETE(req('DELETE'), ctx('openrouter')),
    method: 'DELETE',
    url: '/api/v1/admin/external-credentials/openrouter',
    body: '',
  },
];

describe('external credentials BFF -> Rust /api/v1/admin/external-credentials', () => {
  it.each(CASES)('$name hits the exact Rust path, method, body, Host and cookie', async (c) => {
    const res = await c.call();
    expect(res.status).toBeLessThan(300);
    expect(upstream()).toHaveLength(1);
    const seen = upstream()[0];
    expect(seen.method).toBe(c.method);
    expect(seen.url).toBe(c.url);
    expect(seen.body).toBe(c.body);
    expect(seen.headers.cookie).toBe(`vantegrate_session=${jar.session}`);
    expect(seen.headers.host).toBe('acme.localhost:3000');
  });

  it.each(CASES)('$name answers 401 without a session and never calls the backend', async (c) => {
    jar.session = undefined;
    expect((await c.call()).status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });

  it.each(CASES)('$name answers 403 without setup:manage and never calls the route', async (c) => {
    me.reply = { status: 200, body: meBody(['orders:read']) };
    expect((await c.call()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('encodes the provider so it cannot escape the route', async () => {
    await one.DELETE(req('DELETE'), ctx('../x?y'));
    expect(upstream()[0].url).toBe('/api/v1/admin/external-credentials/..%2Fx%3Fy');
  });

  it('relays the list without adding anything', async () => {
    const body = { credentials: [{ provider: 'openrouter', label: 'OpenRouter', configured: false }] };
    await stub.close();
    stub = await startStub({ body: JSON.stringify(body) });
    process.env.BACK_URL = stub.url;
    expect(await (await list.GET()).json()).toEqual(body);
  });

  it('relays the validation refusal with its code and never echoes the secret or logs it', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    await stub.close();
    stub = await startStub({
      status: 422,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ code: 'CREDENTIAL_INVALID', status: 422, title: 'x', detail: 'rechazada' }),
    });
    process.env.BACK_URL = stub.url;
    const res = await one.PUT(req('PUT', PUT_BODY), ctx('openrouter'));
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text).code).toBe('CREDENTIAL_INVALID');
    expect(text).not.toContain(SECRET);
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain(SECRET);
    }
  });
});
