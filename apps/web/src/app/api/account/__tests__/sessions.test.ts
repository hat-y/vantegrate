// @vitest-environment node
// «Dónde está abierta» and one's own email, BFF: which cookies reach the API, what comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubReply, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';
import { calls, json, problem, refreshBody, req, setCookies } from '../../auth/__tests__/helpers';

const jar = vi.hoisted(() => ({ session: 'acc' as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined),
  }),
  headers: async () => new Headers(),
}));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: () => ({ sub: 'u' }) }));

import { GET as listSessions } from '../sessions/route';
import { DELETE as closeOne } from '../sessions/[id]/route';
import { POST as closeOthers } from '../sessions/close-others/route';
import * as emailChange from '../email-change/route';
import { POST as resend } from '../email-change/resend/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
async function start(reply: (r: StubRequest) => StubReply) {
  stub = await startStubBackend(reply);
  process.env.BACK_URL = stub.url;
}
beforeEach(() => (jar.session = 'acc'));
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
  stub = undefined as never;
});

const BOTH = 'vantegrate_session=acc; vantegrate_refresh=ref';
const SESSION_ONLY = 'vantegrate_session=acc';
const r = (path: string, method = 'GET', body?: unknown) => req(path, { method, cookie: BOTH, body });
const id = (value: string) => ({ params: Promise.resolve({ id: value }) });
const list = () => listSessions(r('/api/account/sessions'));
const close = (value = 's2') => closeOne(r(`/api/account/sessions/${value}`, 'DELETE'), id(value));
const others = () => closeOthers(r('/api/account/sessions/close-others', 'POST'));

const SESSIONS = { sessions: [{ id: 's1', device: null, address: null, startedAt: 'a', lastSeenAt: 'b', current: true }] };

describe('sessions', () => {
  it('lists them, sending both cookies so the API knows which one is asking', async () => {
    await start(() => json(200, SESSIONS));
    const res = await list();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SESSIONS);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.getSetCookie()).toEqual([]);
    const [up] = calls(stub.requests, '/api/v1/me/sessions');
    expect(up.method).toBe('GET');
    expect(up.headers.cookie).toBe(BOTH);
  });

  it('closes one: 204 and this browser keeps its session', async () => {
    await start(() => ({ status: 204 }));
    const res = await close('a b');
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie()).toEqual([]);
    const [up] = calls(stub.requests, '/api/v1/me/sessions/a%20b');
    expect(up.method).toBe('DELETE');
    expect(up.headers.cookie).toBe(BOTH);
  });

  it('closing the current one drops the cookies the API dropped', async () => {
    await start(() => ({ status: 204, headers: { 'set-cookie': 'vantegrate_refresh=; Path=/; Max-Age=0' } }));
    const res = await close('s1');
    expect(res.status).toBe(204);
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session).toMatchObject({ value: '', maxAge: 0 });
    expect(cookies.vantegrate_refresh).toMatchObject({ value: '', maxAge: 0 });
  });

  it('closes the others and relays the count', async () => {
    await start(() => json(200, { closed: 2 }));
    const res = await others();
    expect(await res.json()).toEqual({ closed: 2 });
    const [up] = calls(stub.requests, '/api/v1/me/sessions/close-others');
    expect(up.method).toBe('POST');
    expect(up.headers.cookie).toBe(BOTH);
  });

  it('relays the 409 with its message and no internal text', async () => {
    const message = 'No pudimos reconocer esta sesión. Volvé a ingresar para cerrar las demás.';
    await start(() => problem(409, 'CONFLICT', message));
    const res = await others();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ error: message, code: 'CONFLICT' });
    expect(body.title).toBeUndefined();
  });

  it('refreshes once and retries with the rotated pair, both cookies', async () => {
    await start((up) => {
      if (up.url === '/api/v1/auth/refresh') return json(200, refreshBody('acc-2', 'ref-2'));
      return up.headers.cookie?.includes('acc-2') ? json(200, SESSIONS) : problem(401, 'UNAUTHORIZED', 'x');
    });
    const res = await list();
    expect(res.status).toBe(200);
    expect(calls(stub.requests, '/api/v1/me/sessions').at(-1)!.headers.cookie).toBe(
      'vantegrate_session=acc-2; vantegrate_refresh=ref-2',
    );
    expect(setCookies(res).vantegrate_refresh.value).toBe('ref-2');
  });

  it.each([
    ['list', list],
    ['close', () => close()],
    ['close others', others],
  ])('%s without a session: 401 and nothing reaches the API', async (_name, call) => {
    jar.session = undefined;
    await start(() => json(200, {}));
    expect((await call()).status).toBe(401);
    expect(stub.requests).toEqual([]);
  });
});

const ask = () => emailChange.POST(r('/api/account/email-change', 'POST', { newEmail: 'n@x.test', password: 'pw' }));
const PENDING = { newEmail: 'n@x.test', expiresAt: '2026-12-24T00:00:00Z' };

describe('one’s own email', () => {
  it('reads, asks, resends and cancels, without ever sending the refresh cookie', async () => {
    await start((up) =>
      up.method === 'DELETE' ? { status: 204 } : json(up.method === 'GET' ? 200 : 202, PENDING),
    );
    expect(await (await emailChange.GET(r('/api/account/email-change'))).json()).toEqual(PENDING);
    const asked = await ask();
    expect(asked.status).toBe(202);
    expect((await resend(r('/api/account/email-change/resend', 'POST'))).status).toBe(202);
    expect((await emailChange.DELETE(r('/api/account/email-change', 'DELETE'))).status).toBe(204);
    expect(stub.requests.map((x) => `${x.method} ${x.url}`)).toEqual([
      'GET /api/v1/me/email-change',
      'POST /api/v1/me/email-change',
      'POST /api/v1/me/email-change/resend',
      'DELETE /api/v1/me/email-change',
    ]);
    for (const up of stub.requests) expect(up.headers.cookie).toBe(SESSION_ONLY);
    expect(JSON.parse(stub.requests[1].body)).toEqual({ newEmail: 'n@x.test', password: 'pw' });
  });

  it('a wrong password is said as such and is not tried twice', async () => {
    await start(() => problem(401, 'UNAUTHORIZED', 'Invalid credentials'));
    const res = await ask();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'La contraseña actual no es correcta.', code: 'WRONG_CURRENT_PASSWORD' });
    expect(calls(stub.requests, '/api/v1/me/email-change')).toHaveLength(1);
    expect(calls(stub.requests, '/api/v1/auth/refresh')).toHaveLength(0);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('keeps the rotated session when the password turns out wrong after a refresh', async () => {
    await start((up) => {
      if (up.url === '/api/v1/auth/refresh') return json(200, refreshBody('acc-2', 'ref-2'));
      return up.headers.cookie?.includes('acc-2')
        ? problem(401, 'UNAUTHORIZED', 'Invalid credentials')
        : problem(401, 'UNAUTHORIZED', 'Authentication required');
    });
    const res = await ask();
    expect((await res.json()).code).toBe('WRONG_CURRENT_PASSWORD');
    expect(setCookies(res).vantegrate_refresh.value).toBe('ref-2');
  });

  it('relays the address in use', async () => {
    await start(() => problem(409, 'EMAIL_IN_USE', 'El correo ya está en uso'));
    const res = await ask();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('EMAIL_IN_USE');
  });

  it('without a session nothing reaches the API', async () => {
    jar.session = undefined;
    await start(() => json(200, {}));
    expect((await ask()).status).toBe(401);
    expect((await emailChange.GET(r('/api/account/email-change'))).status).toBe(401);
    expect(stub.requests).toEqual([]);
  });
});
