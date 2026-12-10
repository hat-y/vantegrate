// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { calls, HOST, json, req, setCookies } from '../__tests__/helpers';
import { GET, POST } from './route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0] = json(200, { ok: true })) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const COOKIE = 'vantegrate_session=acc; vantegrate_refresh=ref-out';

function expectCleared(res: Response) {
  const cookies = setCookies(res);
  expect(cookies.vantegrate_session).toMatchObject({ value: '', maxAge: 0 });
  expect(cookies.vantegrate_refresh).toMatchObject({ value: '', maxAge: 0 });
  expect(cookies.vantegrate_pwchange).toMatchObject({ value: '', maxAge: 0 });
}

describe('POST /api/auth/logout', () => {
  it('revokes the refresh token in the backend (with the Host) and clears both cookies', async () => {
    await start();
    const res = await POST(req('/api/auth/logout', { method: 'POST', cookie: COOKIE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true });
    expectCleared(res);
    const [upstream] = calls(stub.requests, '/api/v1/auth/logout');
    expect(upstream.method).toBe('POST');
    expect(JSON.parse(upstream.body)).toEqual({ refreshToken: 'ref-out' });
    expect(upstream.headers.host).toBe(HOST);
  });

  it('still clears the cookies when the backend is down', async () => {
    await start();
    process.env.BACK_URL = 'http://127.0.0.1:1';
    const res = await POST(req('/api/auth/logout', { method: 'POST', cookie: COOKIE }));
    expect(res.status).toBe(200);
    expectCleared(res);
  });

  it('still clears the cookies when the backend answers 500', async () => {
    await start({ status: 500, body: '{}' });
    const res = await POST(req('/api/auth/logout', { method: 'POST', cookie: COOKIE }));
    expect(res.status).toBe(200);
    expectCleared(res);
  });

  it('without a refresh cookie there is nothing to revoke: no backend call, cookies cleared', async () => {
    await start();
    const res = await POST(req('/api/auth/logout', { method: 'POST', cookie: 'vantegrate_session=acc' }));
    expect(res.status).toBe(200);
    expectCleared(res);
    expect(stub.requests).toEqual([]);
  });
});

const SAME = { 'sec-fetch-site': 'same-origin' };

describe('GET /api/auth/logout (redirect target of a dead session)', () => {
  it('same-origin navigation (the app\'s own redirect): revokes, clears and redirects to /login', async () => {
    await start();
    const res = await GET(req('/api/auth/logout', { cookie: COOKIE, headers: SAME }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    expectCleared(res);
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(1);
  });

  it('a navigation the user typed or bookmarked (Sec-Fetch-Site none) ends the session', async () => {
    await start();
    const res = await GET(req('/api/auth/logout', { cookie: COOKIE, headers: { 'sec-fetch-site': 'none' } }));
    expect(res.status).toBe(307);
    expectCleared(res);
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(1);
  });

  it('browsers without Fetch Metadata: a same-origin Referer or Origin counts', async () => {
    await start();
    const variants: Array<Record<string, string>> = [
      { referer: `http://${HOST}/dashboard` },
      { origin: `http://${HOST}` },
    ];
    for (const headers of variants) {
      const res = await GET(req('/api/auth/logout', { cookie: COOKIE, headers }));
      expect(res.status).toBe(307);
      expectCleared(res);
    }
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(2);
  });

  it.each([
    ['cross-site Sec-Fetch-Site', { 'sec-fetch-site': 'cross-site' }],
    ['same-site (another tenant subdomain) Sec-Fetch-Site', { 'sec-fetch-site': 'same-site' }],
    ['cross-site Referer', { referer: 'https://evil.example/post' }],
    ['opaque Origin', { origin: 'null' }],
    ['cross-site Referer even if Sec-Fetch-Site were absent', { referer: 'https://other.localhost:3000/' }],
    ['no evidence at all (fail closed)', {}],
    ['Sec-Fetch-Site cross-site beats a same-origin Referer', { 'sec-fetch-site': 'cross-site', referer: `http://${HOST}/x` }],
  ])('%s: does not revoke, does not clear the cookies, asks for confirmation', async (_name, headers) => {
    await start();
    const res = await GET(req('/api/auth/logout', { cookie: COOKIE, headers }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(stub.requests).toEqual([]);
    const html = await res.text();
    expect(html).toContain('Cerrar sesión');
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/auth/logout"');
  });
});

describe('POST /api/auth/logout from another origin', () => {
  it.each([
    ['cross-site Sec-Fetch-Site', { 'sec-fetch-site': 'cross-site' }],
    ['same-site Sec-Fetch-Site', { 'sec-fetch-site': 'same-site' }],
    ['foreign Origin', { origin: 'https://evil.example' }],
  ])('%s: 403, no revoke, cookies untouched', async (_name, headers) => {
    await start();
    const res = await POST(req('/api/auth/logout', { method: 'POST', cookie: COOKIE, headers }));
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(stub.requests).toEqual([]);
  });

  it('same-origin POST (fetch from the app, Origin = Host) revokes and clears', async () => {
    await start();
    const res = await POST(
      req('/api/auth/logout', { method: 'POST', cookie: COOKIE, headers: { origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin' } }),
    );
    expect(res.status).toBe(200);
    expectCleared(res);
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(1);
  });

  it('the confirmation form (a document navigation) ends the session and lands on /login', async () => {
    await start();
    const res = await POST(
      req('/api/auth/logout', {
        method: 'POST',
        cookie: COOKIE,
        headers: { origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'document' },
      }),
    );
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    expectCleared(res);
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(1);
  });
});
