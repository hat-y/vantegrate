// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

// The ambient Next request context (what `headers()` returns inside a route
// handler) is the only thing faked here; the backend is a real local server.
vi.mock('next/headers', () => ({
  cookies: vi.fn(),
  headers: vi.fn(async () => new Headers({ host: 'sapsa.localhost:3000' })),
}));

vi.mock('server-only', () => ({}));

import { proxyToBack } from '../_shared';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

beforeEach(async () => {
  stub = await startStubBackend((r) =>
    r.url.startsWith('/api/boom')
      ? {
          status: 409,
          headers: { 'content-type': 'application/problem+json' },
          body: JSON.stringify({ title: 'Conflict', status: 409, detail: 'dup', code: 'DUP' }),
        }
      : { body: '{"users":[]}' },
  );
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('setup proxyToBack', () => {
  it('forwards method, body, cookie and the public Host of the ambient request', async () => {
    const res = await proxyToBack({
      cookieHeader: 'vantegrate_session=t',
      path: '/api/users?page=2',
      method: 'PUT',
      bodyText: '{"a":1}',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ users: [] });
    const seen = stub.requests[0];
    expect(seen.method).toBe('PUT');
    expect(seen.url).toBe('/api/users?page=2');
    expect(seen.body).toBe('{"a":1}');
    expect(seen.headers.cookie).toBe('vantegrate_session=t');
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
  });

  it('adapts problem+json errors for the frontend', async () => {
    const res = await proxyToBack({
      cookieHeader: 'vantegrate_session=t',
      path: '/api/boom',
      method: 'POST',
      bodyText: '{}',
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ message: 'La acción entra en conflicto con el estado actual. Recargá e intentá de nuevo.', code: 'DUP', status: 409 });
  });

  it('answers 502 when the backend is unreachable', async () => {
    await stub.close();
    const res = await proxyToBack({ cookieHeader: 'c=1', path: '/api/users', method: 'GET' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo contactar el servidor. Intentá de nuevo.' });
  });
});
