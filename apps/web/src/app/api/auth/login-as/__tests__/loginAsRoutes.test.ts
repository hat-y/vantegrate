// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { calls, json, problem, refreshBody, req, setCookies } from '../../__tests__/helpers';
import * as viewRefresh from '../refresh/route';
import * as viewExit from '../exit/route';
import * as normalRefresh from '../../refresh/route';
import * as logout from '../../logout/route';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const TARGET = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a99';
const USERS_PATH = `/setup/administracion/users?usuario=${TARGET}`;
/** A tab in a view: the target's token, no refresh cookie, the admin's own pair stashed. */
const VIEW_COOKIE = [
  'vantegrate_session=view-token',
  'vantegrate_admin_session=admin-token',
  'vantegrate_admin_refresh=admin-refresh',
  `vantegrate_login_as=${TARGET}`,
].join('; ');
const NORMAL_COOKIE = 'vantegrate_session=own; vantegrate_refresh=own-refresh';
const viewBody = { accessToken: 'view-token-2', expiresIn: 900, sessionId: 's1' };

function expectAdminRestored(res: Response) {
  const cookies = setCookies(res);
  expect(cookies.vantegrate_session).toMatchObject({ value: 'admin-token', httpOnly: true });
  expect(cookies.vantegrate_refresh).toMatchObject({ value: 'admin-refresh', httpOnly: true });
  for (const name of ['vantegrate_admin_session', 'vantegrate_admin_refresh', 'vantegrate_login_as']) {
    expect(cookies[name]).toMatchObject({ value: '', maxAge: 0 });
  }
}

describe('POST /api/auth/login-as/refresh', () => {
  it('renews the view token only, with the current view token', async () => {
    await start(json(200, viewBody));
    const res = await viewRefresh.POST(req('/api/auth/login-as/refresh', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, expiresIn: 900 });
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session).toMatchObject({ value: 'view-token-2', httpOnly: true });
    expect(cookies.vantegrate_refresh).toBeUndefined();
    expect(cookies.vantegrate_admin_session).toBeUndefined();
    const [upstream] = calls(stub.requests, '/api/v1/auth/login-as/refresh');
    expect(upstream.headers.cookie).toBe('vantegrate_session=view-token');
  });

  it.each([401, 403])('a %s ends the view: the admin cookies come back', async (status) => {
    await start(problem(status, 'UNAUTHORIZED', 'x'));
    const res = await viewRefresh.POST(req('/api/auth/login-as/refresh', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ ended: true, redirectTo: USERS_PATH });
    expectAdminRestored(res);
  });

  it('backend 5xx: 502 and no cookie changes', async () => {
    await start(problem(500, 'INTERNAL_ERROR', 'boom'));
    const res = await viewRefresh.POST(req('/api/auth/login-as/refresh', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(502);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('outside a view: 409 and the backend is not called', async () => {
    await start(json(200, viewBody));
    const res = await viewRefresh.POST(req('/api/auth/login-as/refresh', { method: 'POST', cookie: NORMAL_COOKIE }));
    expect(res.status).toBe(409);
    expect(stub.requests).toEqual([]);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe('POST /api/auth/login-as/exit', () => {
  it('closes the view in the backend, restores the admin and says where to go back', async () => {
    await start(json(200, { ok: true }));
    const res = await viewExit.POST(req('/api/auth/login-as/exit', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, redirectTo: USERS_PATH });
    expectAdminRestored(res);
    const [upstream] = calls(stub.requests, '/api/v1/auth/login-as/exit');
    expect(upstream.method).toBe('POST');
    expect(upstream.headers.cookie).toBe('vantegrate_session=view-token');
  });

  it('a view the backend already closed (401) still returns the admin to their session', async () => {
    await start(problem(401, 'UNAUTHORIZED', 'x'));
    const res = await viewExit.POST(req('/api/auth/login-as/exit', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(200);
    expectAdminRestored(res);
  });

  it('a document navigation is redirected to the user in Setup', async () => {
    await start(json(200, { ok: true }));
    const res = await viewExit.POST(
      req('/api/auth/login-as/exit', { method: 'POST', cookie: VIEW_COOKIE, headers: { 'sec-fetch-dest': 'document' } }),
    );
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get('location')!).pathname + new URL(res.headers.get('location')!).search).toBe(USERS_PATH);
    expectAdminRestored(res);
  });

  it('without the admin cookies the view just ends: every cookie cleared', async () => {
    await start(json(200, { ok: true }));
    const cookie = `vantegrate_session=view-token; vantegrate_login_as=${TARGET}`;
    const res = await viewExit.POST(req('/api/auth/login-as/exit', { method: 'POST', cookie }));
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session).toMatchObject({ value: '', maxAge: 0 });
    expect(cookies.vantegrate_login_as).toMatchObject({ value: '', maxAge: 0 });
  });

  it('outside a view: 409, nothing called, nothing changed', async () => {
    await start(json(200, { ok: true }));
    const res = await viewExit.POST(req('/api/auth/login-as/exit', { method: 'POST', cookie: NORMAL_COOKIE }));
    expect(res.status).toBe(409);
    expect(stub.requests).toEqual([]);
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe('the normal session routes during a view', () => {
  it('POST /api/auth/refresh never mints a normal token: it renews the view', async () => {
    await start((r) =>
      r.url === '/api/v1/auth/login-as/refresh' ? json(200, viewBody) : json(200, refreshBody('target-access', 'target-refresh')),
    );
    // Even a stray refresh cookie must not be used.
    const res = await normalRefresh.POST(
      req('/api/auth/refresh', { method: 'POST', cookie: `${VIEW_COOKIE}; vantegrate_refresh=stray` }),
    );
    expect(res.status).toBe(200);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toEqual([]);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session.value).toBe('view-token-2');
    expect(cookies.vantegrate_refresh).toBeUndefined();
  });

  it('GET /api/auth/refresh in a view renews the view and goes back', async () => {
    await start(json(200, viewBody));
    const res = await normalRefresh.GET(req('/api/auth/refresh?next=/inicio', { cookie: VIEW_COOKIE }));
    expect(res.status).toBe(307);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toEqual([]);
    expect(setCookies(res).vantegrate_session.value).toBe('view-token-2');
  });

  it('a refused view during POST /api/auth/refresh restores the admin', async () => {
    await start(problem(401, 'UNAUTHORIZED', 'x'));
    const res = await normalRefresh.POST(req('/api/auth/refresh', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(401);
    expectAdminRestored(res);
  });

  it('logout in a view exits the view first, revokes the admin session and clears everything', async () => {
    await start(json(200, { ok: true }));
    const res = await logout.POST(req('/api/auth/logout', { method: 'POST', cookie: VIEW_COOKIE }));
    expect(res.status).toBe(200);
    const order = stub.requests.map((r) => r.url);
    expect(order).toEqual(['/api/v1/auth/login-as/exit', '/api/v1/auth/logout']);
    expect(JSON.parse(calls(stub.requests, '/api/v1/auth/logout')[0].body)).toEqual({ refreshToken: 'admin-refresh' });
    const cookies = setCookies(res);
    for (const name of [
      'vantegrate_session',
      'vantegrate_refresh',
      'vantegrate_admin_session',
      'vantegrate_admin_refresh',
      'vantegrate_login_as',
    ]) {
      expect(cookies[name]).toMatchObject({ value: '', maxAge: 0 });
    }
  });

  it('logout outside a view is unchanged: no exit call', async () => {
    await start(json(200, { ok: true }));
    const res = await logout.POST(req('/api/auth/logout', { method: 'POST', cookie: NORMAL_COOKIE }));
    expect(res.status).toBe(200);
    expect(stub.requests.map((r) => r.url)).toEqual(['/api/v1/auth/logout']);
  });
});
