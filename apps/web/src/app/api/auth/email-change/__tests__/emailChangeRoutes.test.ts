// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startStubBackend, type StubReply } from '@/core/lib/backend/__tests__/stubServer';
import { POST as confirm } from '../confirm/route';
import { GET as tokenInfo } from '../token/[token]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: StubReply;

const HOST = 'sapsa.localhost:3000';
const problem = (status: number, code: string): StubReply => ({
  status,
  headers: { 'content-type': 'application/problem+json' },
  body: JSON.stringify({ title: 't', status, detail: 'detalle técnico', code }),
});
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost:3000/api/auth/email-change/confirm', {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const get = (token: string) =>
  tokenInfo(new Request('http://localhost:3000/x', { headers: { host: HOST } }), {
    params: Promise.resolve({ token }),
  });

beforeEach(async () => {
  reply = { status: 204, body: '' };
  stub = await startStubBackend(() => reply);
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('POST /api/auth/email-change/confirm (public)', () => {
  it('forwards only the token and the tenant Host, no session, and answers {success:true}', async () => {
    const res = await confirm(post({ token: 'tok', email: 'evil@x.test', host: 'evil.test' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].url).toBe('/api/v1/auth/email-change/confirm');
    expect(stub.requests[0].method).toBe('POST');
    expect(stub.requests[0].headers.host).toBe(HOST);
    expect(stub.requests[0].headers.cookie).toBeUndefined();
    expect(JSON.parse(stub.requests[0].body)).toEqual({ token: 'tok' });
  });

  it('relays dead links, a taken address and the rate limit in Spanish, without technical text', async () => {
    for (const [r, status, code, text] of [
      [problem(410, 'LINK_EXPIRED'), 410, 'LINK_EXPIRED', 'El enlace venció.'],
      [problem(410, 'LINK_INVALID'), 410, 'LINK_INVALID', 'El enlace no es válido o ya se usó.'],
      [problem(409, 'EMAIL_IN_USE'), 409, 'EMAIL_IN_USE', 'Ese correo ya lo usa otra persona de la organización.'],
    ] as const) {
      reply = r;
      const res = await confirm(post({ token: 'tok' }));
      const body = (await res.json()) as { error: string; code: string };
      expect([res.status, body.code, body.error]).toEqual([status, code, text]);
      expect(JSON.stringify(body)).not.toContain('detalle técnico');
    }
    reply = { ...problem(429, 'RATE_LIMITED'), headers: { 'content-type': 'application/problem+json', 'retry-after': '60' } };
    const limited = await confirm(post({ token: 'tok' }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
  });

  it('refuses a missing token, a bad body and a cross-site request without calling the backend', async () => {
    expect((await confirm(post({}))).status).toBe(410);
    expect((await confirm(post('no json'))).status).toBe(400);
    expect((await confirm(post({ token: 'tok' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect(stub.requests).toHaveLength(0);
  });
});

describe('GET /api/auth/email-change/token/{token} (public)', () => {
  it('returns only the info, encodes the token in the path and forwards the Host', async () => {
    reply = {
      status: 200,
      body: JSON.stringify({ displayName: 'Ana', newEmail: 'n@x.test', expiresAt: 'x', secret: 'no' }),
    };
    const res = await get('a/b');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: 'Ana', newEmail: 'n@x.test', expiresAt: 'x' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(stub.requests[0].url).toBe('/api/v1/auth/email-change/token/a%2Fb');
    expect(stub.requests[0].headers.host).toBe(HOST);
    expect(stub.requests[0].headers.cookie).toBeUndefined();
  });

  it('maps an expired link and any other dead one to their codes', async () => {
    reply = problem(410, 'LINK_EXPIRED');
    expect(((await (await get('t')).json()) as { code: string }).code).toBe('LINK_EXPIRED');
    reply = problem(404, 'NOT_FOUND');
    const res = await get('t');
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([410, 'LINK_INVALID']);
  });
});
