// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';
import { calls, HOST, json, problem, refreshBody, req, setCookies } from '../__tests__/helpers';
import { POST } from './route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const COOKIE = 'vantegrate_session=acc; vantegrate_refresh=ref-1';
const BODY = { currentPassword: 'Temporal-pass-123', newPassword: 'Nueva-clave-segura-1' };
const post = (opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  POST(
    req('/api/auth/password', {
      method: 'POST',
      cookie: opts.cookie === undefined ? COOKIE : opts.cookie,
      body: 'body' in opts ? opts.body : BODY,
      headers: opts.headers,
    }),
  );

describe('POST /api/auth/password', () => {
  it('relays the change with both cookies and the public Host', async () => {
    await start(json(200, { ok: true, revoked: 2 }));
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, revoked: 2 });
    // The temporary-password hint ends with the change (nothing else is rewritten).
    expect(Object.keys(setCookies(res))).toEqual(['vantegrate_pwchange']);
    expect(setCookies(res).vantegrate_pwchange).toMatchObject({ value: '', maxAge: 0 });
    const [upstream] = calls(stub.requests, '/api/v1/auth/password');
    expect(upstream.method).toBe('POST');
    expect(JSON.parse(upstream.body)).toEqual(BODY);
    expect(upstream.headers.cookie).toBe('vantegrate_session=acc; vantegrate_refresh=ref-1');
    expect(upstream.headers.host).toBe(HOST);
  });

  it('refuses a cross-site request before reading anything or calling the backend', async () => {
    await start(json(200, {}));
    const res = await post({ headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
    expect(stub.requests).toEqual([]);
  });

  it('without any session cookie: 401 and no backend call', async () => {
    await start(json(200, {}));
    const res = await post({ cookie: '' });
    expect(res.status).toBe(401);
    expect(stub.requests).toEqual([]);
  });

  it('bad bodies are 400 and never reach the backend', async () => {
    await start(json(200, {}));
    for (const body of [
      {},
      { currentPassword: 'a' },
      { currentPassword: 1, newPassword: 'x' },
      { currentPassword: '', newPassword: 'x' },
      { currentPassword: 'a', newPassword: 'é'.repeat(513) },
    ]) {
      expect((await post({ body })).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect(stub.requests).toEqual([]);
  });

  it('a wrong current password is a Spanish 401 and is NOT replayed after a refresh', async () => {
    await start((r: StubRequest) =>
      r.url === '/api/v1/auth/password'
        ? problem(401, 'UNAUTHORIZED', 'Invalid credentials')
        : json(500, {}),
    );
    const res = await post();
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'La contraseña actual no es correcta.' });
    expect(calls(stub.requests, '/api/v1/auth/password')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(0);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('a rejected new password is a Spanish 400 with the pointers', async () => {
    await start({
      status: 400,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        title: 'Validation failed',
        status: 400,
        detail: 'x',
        code: 'VALIDATION_ERROR',
        errors: [{ pointer: '/newPassword', detail: 'short' }],
      }),
    });
    const res = await post();
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining('8 caracteres'),
      pointers: ['/newPassword'],
    });
  });

  it('PASSWORD_TOO_WEAK keeps its code, level and hints for the strength bar', async () => {
    await start({
      status: 400,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        title: 'Weak',
        status: 400,
        detail: 'x',
        code: 'PASSWORD_TOO_WEAK',
        errors: [
          { pointer: '/newPassword', detail: 'level:1' },
          { pointer: '/newPassword', detail: 'hint:avoid_common' },
          { pointer: '/newPassword', detail: 'hint:add_length' },
        ],
      }),
    });
    const res = await post();
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining('demasiado débil'),
      code: 'PASSWORD_TOO_WEAK',
      level: 1,
      hints: ['avoid_common', 'add_length'],
    });
  });

  it('429 keeps Retry-After', async () => {
    await start(problem(429, 'RATE_LIMITED', 'too many', { 'retry-after': '42' }));
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('42');
  });

  it('an expired access cookie is refreshed first and the rotated cookies ride on the response', async () => {
    await start((r: StubRequest) => {
      if (r.url === '/api/v1/auth/refresh') return json(200, refreshBody('new-acc', 'new-ref'));
      if (r.url === '/api/v1/auth/password') {
        return r.headers.cookie?.includes('vantegrate_session=new-acc')
          ? json(200, { ok: true, revoked: 0 })
          : problem(401, 'UNAUTHORIZED', 'Invalid or missing token');
      }
      return json(404, {});
    });
    const res = await post({ cookie: 'vantegrate_refresh=ref-pre' });
    expect(res.status).toBe(200);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.value).toBe('new-acc');
    expect(cookies.vantegrate_refresh.value).toBe('new-ref');
    const [upstream] = calls(stub.requests, '/api/v1/auth/password');
    expect(upstream.headers.cookie).toBe('vantegrate_session=new-acc; vantegrate_refresh=new-ref');
  });

  it('a stale access cookie (token 401) refreshes ONCE and retries', async () => {
    await start((r: StubRequest) => {
      if (r.url === '/api/v1/auth/refresh') return json(200, refreshBody('new-acc', 'new-ref'));
      return r.headers.cookie?.includes('vantegrate_session=new-acc')
        ? json(200, { ok: true, revoked: 1 })
        : problem(401, 'UNAUTHORIZED', 'Invalid or missing token');
    });
    // Each refresh test uses its own refresh token: rotations of one token are shared for a while.
    const res = await post({ cookie: 'vantegrate_session=stale; vantegrate_refresh=ref-stale' });
    expect(res.status).toBe(200);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/password')).toHaveLength(2);
    expect(setCookies(res).vantegrate_session.value).toBe('new-acc');
  });

  it('a refused refresh clears both cookies', async () => {
    await start((r: StubRequest) =>
      r.url === '/api/v1/auth/refresh'
        ? problem(401, 'UNAUTHORIZED', 'Invalid refresh token')
        : problem(401, 'UNAUTHORIZED', 'Invalid or missing token'),
    );
    const res = await post({ cookie: 'vantegrate_session=stale; vantegrate_refresh=ref-refused' });
    expect(res.status).toBe(401);
    expect(setCookies(res).vantegrate_session).toMatchObject({ value: '', maxAge: 0 });
  });

  it('a backend that is down is a 502', async () => {
    await start(json(200, {}));
    process.env.BACK_URL = 'http://127.0.0.1:1';
    expect((await post()).status).toBe(502);
  });
});
