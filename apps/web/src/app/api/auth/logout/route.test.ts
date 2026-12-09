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

describe('GET /api/auth/logout (redirect target of a dead session)', () => {
  it('revokes, clears and redirects to /login', async () => {
    await start();
    const res = await GET(req('/api/auth/logout', { cookie: COOKIE }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    expectCleared(res);
    expect(calls(stub.requests, '/api/v1/auth/logout')).toHaveLength(1);
  });
});
