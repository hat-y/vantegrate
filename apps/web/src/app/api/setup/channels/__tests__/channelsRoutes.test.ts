// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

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
import * as lines from '../lines/route';
import * as one from '../lines/[id]/route';
import * as msgs from '../lines/[id]/messages/route';
import * as operate from '../lines/[id]/[operation]/route';
import * as sites from '../lines/[id]/sites/route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
let permissions: string[];
const ME_URL = '/api/v1/auth/me';
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/channels', { method, body }) as never;
const ctx = (id: string, operation = '') => ({ params: Promise.resolve({ id, operation }) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  permissions = ['setup:manage'];
  stub = await startStubBackend((r) => ({
    status: 200,
    body:
      r.url === ME_URL
        ? JSON.stringify({
            user: { email: 'a@b.c', role_key: 'admin', displayName: 'A', permissions, mustChangePassword: false },
            modules: [],
          })
        : '{}',
  }));
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  await stub.close();
});

const BASE = '/api/v1/admin/integrations/channels';
const BODY = JSON.stringify({ channel: 'Whatsapp', externalLineId: '1', displayName: 'Ventas' });
const SITES = JSON.stringify({ sites: ['tienda.com.ar'] });
const CASES = [
  { name: 'list', call: () => list.GET(), method: 'GET', url: BASE, body: '' },
  { name: 'create', call: () => lines.POST(req('POST', BODY)), method: 'POST', url: `${BASE}/lines`, body: BODY },
  { name: 'change', call: () => one.PATCH(req('PATCH', BODY), ctx('l1')), method: 'PATCH', url: `${BASE}/lines/l1`, body: BODY },
  { name: 'messages', call: () => msgs.GET(req('GET'), ctx('l1')), method: 'GET', url: `${BASE}/lines/l1/messages`, body: '' },
  { name: 'sites', call: () => sites.GET(req('GET'), ctx('l1')), method: 'GET', url: `${BASE}/lines/l1/sites`, body: '' },
  { name: 'replace sites', call: () => sites.PUT(req('PUT', SITES), ctx('l1')), method: 'PUT', url: `${BASE}/lines/l1/sites`, body: SITES },
  ...['connect', 'test', 'disconnect', 'manual'].map((op) => ({
    name: op,
    call: () => operate.POST(req('POST'), ctx('l1', op)),
    method: 'POST',
    url: `${BASE}/lines/l1/${op}`,
    body: '',
  })),
];

describe('channels BFF -> Rust /api/v1/admin/integrations/channels', () => {
  it.each(CASES)('$name reaches its Rust route with the Host and only the session cookie', async (c) => {
    expect((await c.call()).status).toBe(200);
    expect(upstream().map((r) => [r.method, r.url, r.body])).toEqual([[c.method, c.url, c.body]]);
    expect(upstream()[0]!.headers.cookie).toBe(`vantegrate_session=${jar.session}`);
  });

  it.each(CASES)('$name asks for a session and setup:manage before any upstream call', async (c) => {
    permissions = [];
    expect((await c.call()).status).toBe(403);
    jar.session = undefined;
    expect((await c.call()).status).toBe(401);
    expect(upstream()).toEqual([]);
  });

  it('asks Rust for as many messages as were asked for, and nothing else', async () => {
    const url = 'http://localhost:3000/api/setup/channels/lines/l1/messages?limit=50&x=1';
    await msgs.GET(new Request(url) as never, ctx('l1'));
    expect(upstream()[0]!.url).toBe(`${BASE}/lines/l1/messages?limit=50`);
  });

  it('relays no other operation and keeps an id from leaving its route', async () => {
    expect((await operate.POST(req('POST'), ctx('l1', 'credentials'))).status).toBe(404);
    expect(upstream()).toEqual([]);
    await msgs.GET(req('GET'), ctx('../x?y'));
    expect(upstream()[0]!.url).toBe(`${BASE}/lines/..%2Fx%3Fy/messages`);
    await sites.GET(req('GET'), ctx('../x?y'));
    expect(upstream()[1]!.url).toBe(`${BASE}/lines/..%2Fx%3Fy/sites`);
  });
});
