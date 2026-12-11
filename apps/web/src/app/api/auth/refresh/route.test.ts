// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { calls, HOST, json, problem, refreshBody, req, setCookies } from '../__tests__/helpers';
import { GET, POST } from './route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

// Refresh tokens are single use and rotations are shared per token: every test
// uses its own token value.
const cookie = (refresh: string) => `vantegrate_session=old; vantegrate_refresh=${refresh}`;

describe('POST /api/auth/refresh', () => {
  it('rotates: both cookies re-set from the backend pair, Host forwarded', async () => {
    await start(json(200, refreshBody('acc-2', 'ref-2')));
    const res = await POST(req('/api/auth/refresh', { method: 'POST', cookie: cookie('t-rotate') }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, expiresIn: 900 });
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.value).toBe('acc-2');
    expect(cookies.vantegrate_refresh.value).toBe('ref-2');
    const [upstream] = calls(stub.requests, '/api/v1/auth/refresh');
    expect(JSON.parse(upstream.body)).toEqual({ refreshToken: 't-rotate' });
    expect(upstream.headers.host).toBe(HOST);
  });

  it('refused refresh token: 401 and both cookies cleared', async () => {
    await start(problem(401, 'UNAUTHORIZED', 'Invalid refresh token'));
    const res = await POST(req('/api/auth/refresh', { method: 'POST', cookie: cookie('t-refused') }));
    expect(res.status).toBe(401);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session).toMatchObject({ value: '', maxAge: 0 });
    expect(cookies.vantegrate_refresh).toMatchObject({ value: '', maxAge: 0 });
  });

  it('backend 5xx: 502 and the cookies are kept (session may still be fine)', async () => {
    await start(problem(500, 'INTERNAL_ERROR', 'boom'));
    const res = await POST(req('/api/auth/refresh', { method: 'POST', cookie: cookie('t-5xx') }));
    expect(res.status).toBe(502);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('no refresh cookie: 401, backend not called', async () => {
    await start(json(200, refreshBody('a', 'b')));
    const res = await POST(req('/api/auth/refresh', { method: 'POST', cookie: 'vantegrate_session=old' }));
    expect(res.status).toBe(401);
    expect(stub.requests).toEqual([]);
  });

  it('parallel requests with the same refresh cookie rotate once (reuse would revoke the family)', async () => {
    await start(json(200, refreshBody('acc-3', 'ref-3')));
    const [a, b] = await Promise.all([
      POST(req('/api/auth/refresh', { method: 'POST', cookie: cookie('t-parallel') })),
      POST(req('/api/auth/refresh', { method: 'POST', cookie: cookie('t-parallel') })),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(1);
    expect(setCookies(b).vantegrate_refresh.value).toBe('ref-3');
  });
});

describe('GET /api/auth/refresh?next= (page redirect after a refused session)', () => {
  it('rotates and redirects to next with the loop-guard marker', async () => {
    await start(json(200, refreshBody('acc-4', 'ref-4')));
    const res = await GET(req('/api/auth/refresh?next=%2Fsellium%2Forders%3Fa%3D1', { cookie: cookie('t-get') }));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location')!).pathname + new URL(res.headers.get('location')!).search).toBe(
      '/sellium/orders?a=1',
    );
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.value).toBe('acc-4');
    expect(cookies.vantegrate_refreshed.value).toBe('1');
  });

  it('only same-site paths: an absolute next goes to /inicio', async () => {
    await start(json(200, refreshBody('acc-5', 'ref-5')));
    for (const next of [
      'https://evil.example/x',
      '//evil.example',
      '/\\evil',
      // URL parsing strips tab, LF and CR, so these would become //evil.example.
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r/evil.example',
      '/\u0000/evil.example',
    ]) {
      const res = await GET(req(`/api/auth/refresh?next=${encodeURIComponent(next)}`, { cookie: cookie(`t-open-${next.length}`) }));
      expect(new URL(res.headers.get('location')!).pathname).toBe('/inicio');
      expect(new URL(res.headers.get('location')!).host).toBe(HOST);
    }
  });

  it('redirects to the browser host, not the container hostname', async () => {
    await start(json(200, refreshBody('acc-h', 'ref-h')));
    const res = await GET(
      new Request('https://144c40920ded:3000/api/auth/refresh?next=%2Finicio', {
        headers: {
          host: 'bravik.my.vantegrateos.com',
          'x-forwarded-proto': 'https',
          cookie: cookie('t-host'),
        },
      }),
    );
    expect(res.headers.get('location')).toBe('https://bravik.my.vantegrateos.com/inicio');
  });

  it('refused refresh: lands on /login with both cookies cleared', async () => {
    await start(problem(401, 'UNAUTHORIZED', 'Invalid refresh token'));
    const res = await GET(req('/api/auth/refresh?next=%2Fdashboard', { cookie: cookie('t-get-refused') }));
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.maxAge).toBe(0);
    expect(cookies.vantegrate_refresh.maxAge).toBe(0);
  });

  it('no refresh cookie: /login', async () => {
    await start(json(200, refreshBody('a', 'b')));
    const res = await GET(req('/api/auth/refresh?next=%2Fdashboard'));
    expect(new URL(res.headers.get('location')!).pathname).toBe('/login');
    expect(stub.requests).toEqual([]);
  });
});
