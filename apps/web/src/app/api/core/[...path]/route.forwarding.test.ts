// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startStubBackend,
  type StubReply,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({
  authorizeCoreRequest: vi.fn().mockResolvedValue({
    ok: true,
    cookieHeader: 'vantegrate_session=tok',
  }),
}));
vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: vi.fn().mockResolvedValue(undefined),
  appNameForCorePath: () => null,
}));

import * as route from './route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: StubReply;

const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) });

function incoming(method: string, path: string, init: RequestInit = {}) {
  return new Request(`http://localhost:3000/api/core/${path}`, {
    method,
    ...init,
    headers: { host: 'sapsa.localhost:3000', ...(init.headers as object) },
  }) as never;
}

beforeEach(async () => {
  reply = { body: '{"ok":true}' };
  stub = await startStubBackend((r) => (r.method === 'DELETE' ? { status: 204 } : reply));
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('/api/core/[...path] proxy', () => {
  it('forwards PUT with body and If-Match, returns the ETag (previously 405)', async () => {
    reply = { status: 200, headers: { ETag: '"v2"' }, body: '{"view":1}' };
    const res = await route.PUT(
      incoming('PUT', 'v1/views/7', {
        body: '{"name":"x"}',
        headers: { 'content-type': 'application/json', 'if-match': '"v1"' },
      }),
      ctx('v1', 'views', '7'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBe('"v2"');
    expect(await res.json()).toEqual({ view: 1 });
    const seen = stub.requests[0];
    expect(seen.method).toBe('PUT');
    expect(seen.url).toBe('/api/v1/views/7');
    expect(seen.body).toBe('{"name":"x"}');
    expect(seen.headers['if-match']).toBe('"v1"');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
  });

  it('forwards DELETE with If-Match and relays 204 (previously 405)', async () => {
    const res = await route.DELETE(
      incoming('DELETE', 'v1/views/7', { headers: { 'if-match': '"v3"' } }),
      ctx('v1', 'views', '7'),
    );
    expect(res.status).toBe(204);
    expect(stub.requests[0].method).toBe('DELETE');
    expect(stub.requests[0].headers['if-match']).toBe('"v3"');
  });

  it('relays a 412 problem+json as the legacy shape, keeping code and extensions', async () => {
    reply = {
      status: 412,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        title: 'Precondition Failed',
        status: 412,
        detail: 'stale view',
        code: 'VIEW_STALE',
        errors: [{ pointer: '/etag' }],
      }),
    };
    const res = await route.PUT(
      incoming('PUT', 'v1/views/7', { body: '{}', headers: { 'if-match': '"old"' } }),
      ctx('v1', 'views', '7'),
    );
    expect(res.status).toBe(412);
    const body = await res.json();
    expect(body).toMatchObject({
      message: 'Los datos cambiaron desde que los abriste. Recargá e intentá de nuevo.',
      code: 'VIEW_STALE',
      errors: [{ pointer: '/etag' }],
    });
  });

  it('still forwards GET with query string, cookie and Host', async () => {
    const res = await route.GET(incoming('GET', 'leads?limit=5&q=a'), ctx('leads'));
    expect(res.status).toBe(200);
    const seen = stub.requests[0];
    expect(seen.method).toBe('GET');
    expect(seen.url).toBe('/api/leads?limit=5&q=a');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
  });

  it('still forwards POST and PATCH bodies', async () => {
    for (const [name, fn] of [['POST', route.POST], ['PATCH', route.PATCH]] as const) {
      const res = await fn(
        incoming(name, 'leads/1', { body: '{"n":1}', headers: { 'content-type': 'application/json' } }),
        ctx('leads', '1'),
      );
      expect(res.status).toBe(200);
    }
    expect(stub.requests.map((r) => [r.method, r.body])).toEqual([
      ['POST', '{"n":1}'],
      ['PATCH', '{"n":1}'],
    ]);
  });
});
