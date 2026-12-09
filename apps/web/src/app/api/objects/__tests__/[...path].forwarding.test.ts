// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));

const { requireCapability, authorize } = vi.hoisted(() => ({
  requireCapability: vi.fn().mockResolvedValue({}),
  authorize: vi.fn(),
}));
vi.mock('@/custom/lib/permissions/requireCapability', () => ({ requireCapability }));
vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/app/api/objects/_shared', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/app/api/objects/_shared');
  return { ...actual, authorizeObjectsRequest: authorize };
});

import * as route from './../[...path]/route';
import * as adminRoute from '../../admin/custom-objects/[...path]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) });
const incoming = (method: string, url: string, init: RequestInit = {}) =>
  new Request(url, {
    method,
    ...init,
    headers: { host: 'acme.localhost:3000', ...(init.headers as object) },
  }) as never;

beforeEach(async () => {
  stub = await startStubBackend((r) =>
    r.method === 'DELETE' ? { status: 204 } : { headers: { ETag: '"v2"' }, body: '{"ok":1}' },
  );
  process.env.BACK_URL = `${stub.url}/api`;
  authorize.mockResolvedValue({ ok: true, cookieHeader: 'vantegrate_session=tok' });
  requireCapability.mockClear();
});

afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('/api/objects/[...path] forwarding', () => {
  it('forwards PUT with body and If-Match, gated by the edit capability', async () => {
    const res = await route.PUT(
      incoming('PUT', 'http://localhost:3000/api/objects/Customer/views/9', {
        body: '{"name":"v"}',
        headers: { 'if-match': '"v1"' },
      }),
      ctx('Customer', 'views', '9'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"v2"');
    expect(requireCapability).toHaveBeenCalledWith({ apiName: 'Customer', capability: 'edit' });
    const seen = stub.requests[0];
    expect(seen.method).toBe('PUT');
    expect(seen.url).toBe('/api/objects/Customer/views/9');
    expect(seen.body).toBe('{"name":"v"}');
    expect(seen.headers['if-match']).toBe('"v1"');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
    expect(seen.headers.host).toBe('acme.localhost:3000');
  });

  it('forwards DELETE with If-Match and the delete capability, 204 without body', async () => {
    const res = await route.DELETE(
      incoming('DELETE', 'http://localhost:3000/api/objects/Customer/views/9?force=1', {
        headers: { 'if-match': '"v2"' },
      }),
      ctx('Customer', 'views', '9'),
    );
    expect(res.status).toBe(204);
    expect(requireCapability).toHaveBeenCalledWith({ apiName: 'Customer', capability: 'delete' });
    expect(stub.requests[0].url).toBe('/api/objects/Customer/views/9?force=1');
    expect(stub.requests[0].headers['if-match']).toBe('"v2"');
  });

  it('still forwards GET with the query string and the Host', async () => {
    const res = await route.GET(
      incoming('GET', 'http://localhost:3000/api/objects/Customer/records?limit=5'),
      ctx('Customer', 'records'),
    );
    expect(res.status).toBe(200);
    expect(stub.requests[0].url).toBe('/api/objects/Customer/records?limit=5');
    expect(stub.requests[0].headers.host).toBe('acme.localhost:3000');
  });
});

describe('/api/admin/custom-objects/[...path] forwarding', () => {
  it('forwards PUT and DELETE (previously 405)', async () => {
    const put = await adminRoute.PUT(
      incoming('PUT', 'http://localhost:3000/api/admin/custom-objects/x', {
        body: '{"a":1}',
        headers: { 'if-match': '"v1"' },
      }),
      ctx('x'),
    );
    const del = await adminRoute.DELETE(
      incoming('DELETE', 'http://localhost:3000/api/admin/custom-objects/x'),
      ctx('x'),
    );
    expect([put.status, del.status]).toEqual([200, 204]);
    expect(stub.requests.map((r) => [r.method, r.url, r.headers.host])).toEqual([
      ['PUT', '/api/admin/custom-objects/x', 'acme.localhost:3000'],
      ['DELETE', '/api/admin/custom-objects/x', 'acme.localhost:3000'],
    ]);
    expect(stub.requests[0].body).toBe('{"a":1}');
    expect(stub.requests[0].headers['if-match']).toBe('"v1"');
  });
});
