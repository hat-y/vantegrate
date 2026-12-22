// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));
const cookieJar = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      cookieJar.values[name] ? { value: cookieJar.values[name] } : undefined,
  })),
}));

import { POST as login } from '../login/route';
import { POST as refresh } from '../refresh/route';
import { GET as me } from '../me/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const HOST = 'sapsa.localhost:3000';

beforeEach(async () => {
  stub = await startStubBackend({
    status: 401,
    headers: { 'content-type': 'application/problem+json' },
    body: JSON.stringify({
      title: 'Unauthorized',
      status: 401,
      detail: 'Invalid or expired token',
      code: 'UNAUTHORIZED',
    }),
  });
  process.env.BACK_URL = stub.url;
  cookieJar.values = { vantegrate_session: 'sess', vantegrate_refresh: 'ref' };
});

afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('auth BFF routes forward the public Host (tenant by subdomain)', () => {
  it('login', async () => {
    const res = await login(
      new Request('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { host: HOST, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'a@sapsa.com', password: 'pw' }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(stub.requests[0].url).toBe('/api/v1/auth/login');
    expect(stub.requests[0].headers.host).toBe(HOST);
  });

  it('refresh', async () => {
    await refresh(
      new Request('http://localhost:3000/api/auth/refresh', {
        method: 'POST',
        headers: { host: HOST, cookie: 'vantegrate_refresh=host-fwd-token' },
      }),
    );
    expect(stub.requests[0].url).toBe('/api/v1/auth/refresh');
    expect(stub.requests[0].headers.host).toBe(HOST);
  });

  it('me: forwards Host and cookie, and relays the problem as a safe message', async () => {
    const res = await me(
      new Request('http://localhost:3000/api/auth/me', {
        headers: { host: HOST, cookie: 'vantegrate_session=sess' },
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Tu sesión venció. Iniciá sesión de nuevo.' });
    expect(stub.requests[0].headers.host).toBe(HOST);
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=sess');
  });
});
