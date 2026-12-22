// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';
import { calls, HOST, json, problem, refreshBody, req, setCookies } from '../__tests__/helpers';
import { GET } from './route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

// typeshare `MeResponse`
const ME = {
  user: { email: 'admin@sapsa.com', role_key: 'admin', displayName: 'Admin', permissions: ['setup:manage', 'customers:read'] },
  modules: ['sellium-orders'],
};

/** A backend where only `goodAccess` is a valid access token. */
function backend(goodAccess: string, refresh: (r: StubRequest) => ReturnType<typeof json>) {
  return (r: StubRequest) => {
    if (r.url === '/api/v1/auth/refresh') return refresh(r);
    if (r.url === '/api/v1/auth/me') {
      return r.headers.cookie === `vantegrate_session=${goodAccess}`
        ? json(200, ME)
        : problem(401, 'UNAUTHORIZED', 'Invalid or expired token');
    }
    return json(404, {});
  };
}

describe('GET /api/auth/me', () => {
  it('relays /api/v1/auth/me with the session cookie and the public Host', async () => {
    await start(backend('good', () => json(500, {})));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=good; vantegrate_refresh=r-ok' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ME);
    expect(res.headers.getSetCookie()).toEqual([]);
    const [upstream] = calls(stub.requests, '/api/v1/auth/me');
    expect(upstream.headers.cookie).toBe('vantegrate_session=good');
    expect(upstream.headers.host).toBe(HOST);
  });

  it('expired access token: refreshes ONCE, retries and succeeds with rotated cookies', async () => {
    await start(backend('new-acc', () => json(200, refreshBody('new-acc', 'new-ref'))));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=stale; vantegrate_refresh=r-exp' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ME);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.value).toBe('new-acc');
    expect(cookies.vantegrate_refresh.value).toBe('new-ref');
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/me').map((r) => r.headers.cookie)).toEqual([
      'vantegrate_session=stale',
      'vantegrate_session=new-acc',
    ]);
  });

  it('failed refresh logs out: 401 and both cookies cleared, no second /me', async () => {
    await start(backend('never', () => problem(401, 'UNAUTHORIZED', 'Invalid refresh token')));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=stale; vantegrate_refresh=r-dead' }));
    expect(res.status).toBe(401);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.maxAge).toBe(0);
    expect(cookies.vantegrate_refresh.maxAge).toBe(0);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/me')).toHaveLength(1);
  });

  it('refresh that merely fails (5xx): 401 relayed, cookies untouched', async () => {
    await start(backend('never', () => problem(500, 'INTERNAL_ERROR', 'boom') as never));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=stale; vantegrate_refresh=r-5xx' }));
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('a refreshed token the backend still rejects is not refreshed again (once)', async () => {
    await start(backend('never', () => json(200, refreshBody('still-bad', 'ref-bad'))));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=stale; vantegrate_refresh=r-twice' }));
    expect(res.status).toBe(401);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/me')).toHaveLength(2);
  });

  it('only the refresh cookie left (access cookie expired): refreshes and answers', async () => {
    await start(backend('acc-only-ref', () => json(200, refreshBody('acc-only-ref', 'ref-next'))));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_refresh=r-only' }));
    expect(res.status).toBe(200);
    expect(setCookies(res).vantegrate_session.value).toBe('acc-only-ref');
  });

  it('no cookies: 401 and the backend is not called', async () => {
    await start(json(200, ME));
    const res = await GET(req('/api/auth/me'));
    expect(res.status).toBe(401);
    expect(stub.requests).toEqual([]);
  });

  it('/me failing is an error, never an empty permission list (fail-closed)', async () => {
    await start(problem(500, 'INTERNAL_ERROR', 'db down'));
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=good' }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('Ocurrió un error en el servidor. Intentá de nuevo.');
    expect(body.user).toBeUndefined();
  });

  it('backend unreachable: 502', async () => {
    await start(json(200, ME));
    process.env.BACK_URL = 'http://127.0.0.1:1';
    const res = await GET(req('/api/auth/me', { cookie: 'vantegrate_session=good' }));
    expect(res.status).toBe(502);
  });
});
