// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';
import { HOST, json, loginBody, problem, req, setCookies, calls } from '../__tests__/helpers';
import { POST } from './route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: Parameters<typeof startStubBackend>[0];

async function start(r: typeof reply) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}

beforeEach(() => {
  reply = json(200, loginBody('acc-A', 'ref-A'));
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const login = (body: unknown) => POST(req('/api/auth/login', { method: 'POST', body }) as never);

describe('POST /api/auth/login (email, Rust /api/v1/auth/login)', () => {
  it('sets the session and refresh cookies and sends email+password with the public Host', async () => {
    await start(reply);
    const res = await login({ email: ' admin@sapsa.com ', password: 'Secret-123' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, expiresIn: 900 });
    const cookies = setCookies(res);
    expect(cookies.vantegrate_session).toMatchObject({ value: 'acc-A', httpOnly: true });
    expect(cookies.vantegrate_refresh).toMatchObject({ value: 'ref-A', httpOnly: true });

    const [upstream] = calls(stub.requests, '/api/v1/auth/login');
    expect(upstream.method).toBe('POST');
    expect(JSON.parse(upstream.body)).toEqual({ email: 'admin@sapsa.com', password: 'Secret-123' });
    expect(upstream.headers.host).toBe(HOST);
  });

  it('falls back to the `token` alias when accessToken is absent', async () => {
    await start(json(200, { token: 'alias-tok', refreshToken: 'ref-B', expiresIn: 900 }));
    const res = await login({ email: 'a@b.co', password: 'pw' });
    expect(setCookies(res).vantegrate_session.value).toBe('alias-tok');
  });

  it('wrong password: 401 with the Spanish message and no cookies', async () => {
    await start(problem(401, 'INVALID_CREDENTIALS', 'Invalid credentials'));
    const res = await login({ email: 'a@b.co', password: 'bad' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Correo o contraseña incorrectos.' });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('login limit: 429 with the Spanish message, Retry-After kept, no cookies', async () => {
    await start(problem(429, 'RATE_LIMITED', 'Too many attempts', { 'retry-after': '42' }));
    const res = await login({ email: 'a@b.co', password: 'bad' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: 'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá de nuevo.',
    });
    expect(res.headers.get('retry-after')).toBe('42');
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('missing email or password: 400 and the backend is never called', async () => {
    await start(reply);
    for (const body of [{}, { email: 'a@b.co' }, { password: 'x' }, { email: '  ', password: 'x' }]) {
      const res = await login(body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Por favor, introduce tu correo y contraseña.' });
    }
    expect(stub.requests).toEqual([]);
  });

  it('D18 caps: an over-long email or password is refused before the backend', async () => {
    await start(reply);
    const longEmail = login({ email: `${'a'.repeat(250)}@b.co`, password: 'x' });
    const longPassword = login({ email: 'a@b.co', password: 'p'.repeat(1025) });
    expect((await longEmail).status).toBe(400);
    expect((await longPassword).status).toBe(400);
    expect(stub.requests).toEqual([]);
  });

  it('values exactly at the D18 limits reach the backend', async () => {
    await start(reply);
    const email = `${'a'.repeat(249)}@b.co`; // 254 bytes
    expect(Buffer.byteLength(email)).toBe(254);
    const res = await login({ email, password: 'p'.repeat(1024) });
    expect(res.status).toBe(200);
    expect(calls(stub.requests, '/api/v1/auth/login')).toHaveLength(1);
  });

  it('backend 500: 502 generic message and no cookies', async () => {
    await start(problem(500, 'INTERNAL_ERROR', 'boom'));
    const res = await login({ email: 'a@b.co', password: 'pw' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Error de autenticación.' });
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('unusable 200 body (no refresh token): 502 and no cookies', async () => {
    await start(json(200, { accessToken: 'only-access' }));
    const res = await login({ email: 'a@b.co', password: 'pw' });
    expect(res.status).toBe(502);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('backend unreachable: 502 and no cookies', async () => {
    await start(reply);
    process.env.BACK_URL = 'http://127.0.0.1:1';
    const res = await login({ email: 'a@b.co', password: 'pw' });
    expect(res.status).toBe(502);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('malformed JSON body: 400', async () => {
    await start(reply);
    const res = await POST(
      new Request('http://localhost:3000/api/auth/login', { method: 'POST', body: '{nope' }) as never,
    );
    expect(res.status).toBe(400);
    expect(stub.requests).toEqual([]);
  });

  describe('temporary password hint (S29)', () => {
    const me = (mustChangePassword: boolean) =>
      json(200, {
        user: { email: 'a@b.co', displayName: 'A', permissions: [], mustChangePassword },
        modules: [],
      });
    const replyWithMe = (mustChangePassword: boolean) => (r: { url: string }) =>
      r.url === '/api/v1/auth/me' ? me(mustChangePassword) : json(200, loginBody('acc-A', 'ref-A'));

    it('a temporary password sets the hint cookie, read from /me with the new access token', async () => {
      await start(replyWithMe(true) as never);
      const res = await login({ email: 'a@b.co', password: 'pw' });
      expect(res.status).toBe(200);
      expect(setCookies(res).vantegrate_pwchange).toMatchObject({ value: '1', httpOnly: true });
      const [upstream] = calls(stub.requests, '/api/v1/auth/me');
      expect(upstream.headers.cookie).toBe('vantegrate_session=acc-A');
      expect(upstream.headers.host).toBe(HOST);
    });

    it('a permanent password clears any leftover hint (a previous user on the same browser)', async () => {
      await start(replyWithMe(false) as never);
      const res = await login({ email: 'a@b.co', password: 'pw' });
      expect(res.status).toBe(200);
      expect(setCookies(res).vantegrate_pwchange?.maxAge).toBe(0);
    });

    it('an unreadable /me never fails the login (the layout and the backend still gate)', async () => {
      await start(((r: { url: string }) =>
        r.url === '/api/v1/auth/me' ? problem(500, 'INTERNAL', 'boom') : json(200, loginBody('acc-A', 'ref-A'))) as never);
      const res = await login({ email: 'a@b.co', password: 'pw' });
      expect(res.status).toBe(200);
      expect(setCookies(res).vantegrate_session.value).toBe('acc-A');
      // No hint is set; a leftover one is cleared (the backend gate stays authoritative).
      expect(setCookies(res).vantegrate_pwchange?.maxAge).toBe(0);
    });
  });
});
