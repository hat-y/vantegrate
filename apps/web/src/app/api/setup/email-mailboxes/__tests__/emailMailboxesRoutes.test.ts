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

import * as list from '../route';
import * as one from '../[id]/route';
import * as msgs from '../[id]/messages/route';
import * as imap from '../[id]/imap/route';
import * as imapTest from '../[id]/imap/test/route';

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

const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/email-mailboxes', { method, body }) as never;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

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

const BODY = JSON.stringify({ key: 'facturas', name: 'Facturas', purpose: 'arconte' });
const IMAP_BODY = JSON.stringify({ enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail_facturas' });
const CASES = [
  { name: 'GET list', call: () => list.GET(), method: 'GET', url: '/api/v1/admin/email-mailboxes', body: '' },
  { name: 'POST create', call: () => list.POST(req('POST', BODY)), method: 'POST', url: '/api/v1/admin/email-mailboxes', body: BODY },
  { name: 'GET one', call: () => one.GET(req('GET'), ctx('mb-1')), method: 'GET', url: '/api/v1/admin/email-mailboxes/mb-1', body: '' },
  { name: 'PUT one', call: () => one.PUT(req('PUT', BODY), ctx('mb-1')), method: 'PUT', url: '/api/v1/admin/email-mailboxes/mb-1', body: BODY },
  { name: 'DELETE one', call: () => one.DELETE(req('DELETE'), ctx('mb-1')), method: 'DELETE', url: '/api/v1/admin/email-mailboxes/mb-1', body: '' },
  { name: 'PUT imap', call: () => imap.PUT(req('PUT', IMAP_BODY), ctx('mb-1')), method: 'PUT', url: '/api/v1/admin/email-mailboxes/mb-1/imap', body: IMAP_BODY },
  { name: 'POST imap test', call: () => imapTest.POST(req('POST'), ctx('mb-1')), method: 'POST', url: '/api/v1/admin/email-mailboxes/mb-1/imap/test', body: '' },
  { name: 'GET messages', call: () => msgs.GET(req('GET'), ctx('mb-1')), method: 'GET', url: '/api/v1/admin/email-mailboxes/mb-1/messages', body: '' },
];

describe('email mailboxes BFF -> Rust /api/v1/admin/email-mailboxes', () => {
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

  it('encodes the id so it cannot escape the route', async () => {
    await one.DELETE(req('DELETE'), ctx('../x?y'));
    expect(upstream()[0].url).toBe('/api/v1/admin/email-mailboxes/..%2Fx%3Fy');
  });

  it('relays the backend problem status and body untouched', async () => {
    await stub.close();
    const problem = JSON.stringify({ code: 'EMAIL_MAILBOX_KEY_TAKEN', message: 'Ya hay una casilla con esa clave' });
    stub = await startStub({ status: 409, body: problem });
    process.env.BACK_URL = stub.url;
    const res = await list.POST(req('POST', BODY));
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(problem);
  });
});
