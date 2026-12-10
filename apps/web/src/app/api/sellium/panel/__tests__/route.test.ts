// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { startStubBackend, type StubReply } from '@/core/lib/backend/__tests__/stubServer';

const authorize = vi.fn();
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: () => authorize() }));

import { GET } from '../route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let backendReply: StubReply;

const incoming = () =>
  new Request('http://localhost:3000/api/sellium/panel', {
    headers: { host: 'bravik.localhost:3000' },
  });

beforeEach(async () => {
  backendReply = { body: '{}' };
  authorize.mockReset().mockResolvedValue({ ok: true, cookieHeader: 'vantegrate_session=tok' });
  stub = await startStubBackend(() => backendReply);
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('GET /api/sellium/panel', () => {
  it('forwards Host and cookie to /api/v1/sellium/panel and relays the body', async () => {
    const panel = { chat: null, ordersToConfirm: 3, lowStockProducts: null, customersTotal: 9, productsActive: 4 };
    backendReply = { body: JSON.stringify(panel) };
    const res = await GET(incoming());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(panel);
    const seen = stub.requests[0];
    expect(seen.method).toBe('GET');
    expect(seen.url).toBe('/api/v1/sellium/panel');
    expect(seen.headers.host).toBe('bravik.localhost:3000');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
  });

  it('relays a 403 MODULE_NOT_LICENSED problem', async () => {
    backendReply = {
      status: 403,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ type: 'about:blank', title: 'Módulo sin licencia', status: 403, code: 'MODULE_NOT_LICENSED' }),
    };
    const res = await GET(incoming());
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('MODULE_NOT_LICENSED');
  });

  it('answers 401 without calling the backend when there is no session', async () => {
    authorize.mockResolvedValue({ ok: false, response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }) });
    const res = await GET(incoming());
    expect(res.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });
});
