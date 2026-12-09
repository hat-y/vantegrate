// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { proxyToBackend } from '../proxy';
import { startStubBackend, type StubRequest } from './stubServer';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

function setCookieLines(res: Response) {
  return res.headers.getSetCookie();
}

function backend(refresh: () => { status?: number; body?: string }) {
  return (r: StubRequest) => {
    if (r.url === '/api/v1/auth/refresh') return refresh();
    return r.headers.cookie === 'vantegrate_session=fresh'
      ? { status: 200, body: JSON.stringify({ ok: true }) }
      : {
          status: 401,
          headers: { 'content-type': 'application/problem+json' },
          body: JSON.stringify({ title: 'Unauthorized', status: 401, detail: 'expired', code: 'UNAUTHORIZED' }),
        };
  };
}

async function run(refreshReply: () => { status?: number; body?: string }, refreshToken: string) {
  stub = await startStubBackend(backend(refreshReply));
  process.env.BACK_URL = stub.url;
  const source = new Request('http://localhost:3000/api/core/orders', {
    method: 'POST',
    headers: { cookie: `vantegrate_session=stale; vantegrate_refresh=${refreshToken}` },
    body: JSON.stringify({ a: 1 }),
  });
  return proxyToBackend({
    source,
    path: '/api/v1/orders',
    method: 'POST',
    cookieHeader: 'vantegrate_session=stale',
  });
}

describe('proxyToBackend: expired access token', () => {
  it('refreshes once, retries the same request with the new token and rotates the cookies', async () => {
    const res = await run(
      () => ({ body: JSON.stringify({ accessToken: 'fresh', refreshToken: 'next', expiresIn: 900 }) }),
      'px-ok',
    );
    expect(res.status).toBe(200);
    expect(stub.requests.map((r) => r.url)).toEqual([
      '/api/v1/orders',
      '/api/v1/auth/refresh',
      '/api/v1/orders',
    ]);
    expect(stub.requests[2].body).toBe(JSON.stringify({ a: 1 }));
    expect(setCookieLines(res).join('\n')).toMatch(/vantegrate_session=fresh/);
    expect(setCookieLines(res).join('\n')).toMatch(/vantegrate_refresh=next/);
  });

  it('a retry that still gets 401 is relayed without a second refresh', async () => {
    const res = await run(
      () => ({ body: JSON.stringify({ accessToken: 'still-rejected', refreshToken: 'next-2', expiresIn: 900 }) }),
      'px-twice',
    );
    expect(res.status).toBe(401);
    expect(stub.requests.map((r) => r.url)).toEqual([
      '/api/v1/orders',
      '/api/v1/auth/refresh',
      '/api/v1/orders',
    ]);
  });

  it('refused refresh: the 401 is relayed and both cookies are cleared', async () => {
    const res = await run(() => ({ status: 401, body: '{}' }), 'px-dead');
    expect(res.status).toBe(401);
    expect(stub.requests.filter((r) => r.url === '/api/v1/orders')).toHaveLength(1);
    const lines = setCookieLines(res).join('\n');
    expect(lines).toMatch(/vantegrate_session=;.*Max-Age=0/i);
    expect(lines).toMatch(/vantegrate_refresh=;.*Max-Age=0/i);
  });

  it('without a refresh cookie the 401 is relayed untouched (no refresh call)', async () => {
    stub = await startStubBackend(backend(() => ({ status: 500 })));
    process.env.BACK_URL = stub.url;
    const res = await proxyToBackend({
      source: new Request('http://localhost:3000/api/core/x', { headers: { cookie: 'vantegrate_session=stale' } }),
      path: '/api/v1/x',
      method: 'GET',
      cookieHeader: 'vantegrate_session=stale',
    });
    expect(res.status).toBe(401);
    expect(stub.requests.map((r) => r.url)).toEqual(['/api/v1/x']);
    expect(setCookieLines(res)).toEqual([]);
  });
});
