// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startStubBackend, type StubReply } from '@/core/lib/backend/__tests__/stubServer';
import { POST as forgot } from '../forgot/route';
import { POST as reset } from '../reset/route';
import { GET as tokenInfo } from '../token/[token]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: StubReply;

const HOST = 'sapsa.localhost:3000';
const problem = (status: number, code: string, detail: string, headers: Record<string, string> = {}): StubReply => ({
  status,
  headers: { 'content-type': 'application/problem+json', ...headers },
  body: JSON.stringify({ title: detail, status, detail, code }),
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost:3000${path}`, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const params = (token: string) => ({ params: Promise.resolve({ token }) });

beforeEach(async () => {
  reply = { status: 202, body: JSON.stringify({ ok: true }) };
  stub = await startStubBackend(() => reply);
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('POST /api/auth/password/forgot (public)', () => {
  it('forwards the email and the tenant Host, answers 202 {ok:true}', async () => {
    const res = await forgot(post('/api/auth/password/forgot', { email: ' ana@sapsa.com ' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].url).toBe('/api/v1/auth/password/forgot');
    expect(stub.requests[0].method).toBe('POST');
    expect(stub.requests[0].headers.host).toBe(HOST);
    expect(JSON.parse(stub.requests[0].body)).toEqual({ email: 'ana@sapsa.com' });
    expect(stub.requests[0].headers.cookie).toBeUndefined();
  });

  it('does not let the client steer the link: no body field but the email reaches the backend', async () => {
    await forgot(post('/api/auth/password/forgot', { email: 'a@b.co', host: 'evil.test', baseUrl: 'https://evil.test' }));
    expect(JSON.parse(stub.requests[0].body)).toEqual({ email: 'a@b.co' });
  });

  it('429 keeps Retry-After', async () => {
    reply = problem(429, 'RATE_LIMITED', 'slow down', { 'retry-after': '120' });
    const res = await forgot(post('/api/auth/password/forgot', { email: 'a@b.co' }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('120');
  });

  it('refuses an empty email and a cross-site request without calling the backend', async () => {
    expect((await forgot(post('/api/auth/password/forgot', { email: '  ' }))).status).toBe(400);
    expect((await forgot(post('/api/auth/password/forgot', 'no json'))).status).toBe(400);
    const foreign = await forgot(
      post('/api/auth/password/forgot', { email: 'a@b.co' }, { 'sec-fetch-site': 'cross-site' }),
    );
    expect(foreign.status).toBe(403);
    expect(stub.requests).toHaveLength(0);
  });

  it('an address too long to exist gets the same answer without bothering the backend', async () => {
    const res = await forgot(post('/api/auth/password/forgot', { email: `${'a'.repeat(300)}@b.co` }));
    expect(res.status).toBe(202);
    expect(stub.requests).toHaveLength(0);
  });
});

describe('GET /api/auth/password/token/{token} (public)', () => {
  it('returns only the token info and forwards the Host', async () => {
    reply = {
      status: 200,
      body: JSON.stringify({
        purpose: 'invite',
        displayName: 'Ana',
        emailMasked: 'a***@sapsa.com',
        expiresAt: '2026-01-01T00:00:00Z',
        leaked: 'x',
      }),
    };
    const res = await tokenInfo(new Request('http://localhost:3000/x', { headers: { host: HOST } }), params('tok/1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      purpose: 'invite',
      displayName: 'Ana',
      emailMasked: 'a***@sapsa.com',
      expiresAt: '2026-01-01T00:00:00Z',
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(stub.requests[0].url).toBe('/api/v1/auth/password/token/tok%2F1');
    expect(stub.requests[0].headers.host).toBe(HOST);
  });

  it('410 LINK_EXPIRED and LINK_INVALID keep their codes', async () => {
    reply = problem(410, 'LINK_EXPIRED', 'This link has expired');
    const expired = await tokenInfo(new Request('http://localhost:3000/x', { headers: { host: HOST } }), params('t'));
    expect(expired.status).toBe(410);
    expect(((await expired.json()) as { code: string }).code).toBe('LINK_EXPIRED');
    reply = problem(410, 'LINK_INVALID', 'This link is not valid');
    const invalid = await tokenInfo(new Request('http://localhost:3000/x', { headers: { host: HOST } }), params('t'));
    expect(invalid.status).toBe(410);
    expect(((await invalid.json()) as { code: string }).code).toBe('LINK_INVALID');
  });
});

describe('POST /api/auth/password/reset (public)', () => {
  it('forwards token + password and the Host; 204 becomes {success:true}', async () => {
    reply = { status: 204 };
    const res = await reset(post('/api/auth/password/reset', { token: 'tok', newPassword: 'Una-clave-larga-1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(stub.requests[0].url).toBe('/api/v1/auth/password/reset');
    expect(stub.requests[0].headers.host).toBe(HOST);
    expect(JSON.parse(stub.requests[0].body)).toEqual({ token: 'tok', newPassword: 'Una-clave-larga-1' });
  });

  it('maps 410 expired / invalid, 400 policy and 429 to Spanish messages with the code', async () => {
    const body = { token: 'tok', newPassword: 'Una-clave-larga-1' };
    reply = problem(410, 'LINK_EXPIRED', 'This link has expired');
    let res = await reset(post('/api/auth/password/reset', body));
    expect([res.status, await res.json()]).toEqual([410, { error: 'El enlace venció.', code: 'LINK_EXPIRED' }]);
    reply = problem(410, 'LINK_INVALID', 'This link is not valid');
    res = await reset(post('/api/auth/password/reset', body));
    expect(res.status).toBe(410);
    expect(((await res.json()) as { code: string }).code).toBe('LINK_INVALID');
    reply = problem(400, 'VALIDATION_ERROR', 'too short');
    res = await reset(post('/api/auth/password/reset', body));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('al menos 8 caracteres');
    reply = {
      status: 400,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        status: 400,
        detail: 'weak',
        code: 'PASSWORD_TOO_WEAK',
        errors: [
          { pointer: '/newPassword', detail: 'level:0' },
          { pointer: '/newPassword', detail: 'hint:avoid_sequence' },
        ],
      }),
    };
    res = await reset(post('/api/auth/password/reset', body));
    expect([res.status, await res.json()]).toEqual([
      400,
      {
        error: 'La contraseña es demasiado débil. Elegí una más larga o variada.',
        code: 'PASSWORD_TOO_WEAK',
        level: 0,
        hints: ['avoid_sequence'],
      },
    ]);
    reply = problem(429, 'RATE_LIMITED', 'slow', { 'retry-after': '30' });
    res = await reset(post('/api/auth/password/reset', body));
    expect([res.status, res.headers.get('retry-after')]).toEqual([429, '30']);
  });

  it('refuses a missing token or password and cross-site posts without calling the backend', async () => {
    expect((await reset(post('/api/auth/password/reset', { newPassword: 'Una-clave-larga-1' }))).status).toBe(410);
    expect((await reset(post('/api/auth/password/reset', { token: 't' }))).status).toBe(400);
    expect(
      (await reset(post('/api/auth/password/reset', { token: 't', newPassword: 'x' }, { origin: 'https://evil.test' }))).status,
    ).toBe(403);
    expect(stub.requests).toHaveLength(0);
  });

  it('an unreachable backend is a 502, not a success', async () => {
    await stub.close();
    process.env.BACK_URL = 'http://127.0.0.1:1';
    const res = await reset(post('/api/auth/password/reset', { token: 't', newPassword: 'Una-clave-larga-1' }));
    expect(res.status).toBe(502);
    stub = await startStubBackend(() => reply);
  });
});
