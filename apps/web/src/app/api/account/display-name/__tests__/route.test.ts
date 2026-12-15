// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend, type StubRequest } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import { PUT } from '../route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: (r: StubRequest) => { status: number; body: string };
const SESSION = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = SESSION;
  reply = () => ({ status: 200, body: JSON.stringify({ displayName: 'Ana' }) });
  stub = await startStubBackend((r) => reply(r));
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  await stub.close();
});

const put = (body: unknown) =>
  new Request('http://localhost:3000/api/account/display-name', {
    method: 'PUT',
    headers: { host: 'acme.localhost:3000' },
    body: JSON.stringify(body),
  });

describe('PUT /api/account/display-name', () => {
  it('forwards the body, the session and the tenant Host to /api/v1/me/display-name and relays the 200', async () => {
    const res = await PUT(put({ displayName: ' Ana ' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ displayName: 'Ana' });
    const [call] = stub.requests;
    expect(call.url).toBe('/api/v1/me/display-name');
    expect(call.method).toBe('PUT');
    expect(call.headers.host).toBe('acme.localhost:3000');
    expect(call.headers.cookie).toBe(`vantegrate_session=${SESSION}`);
    expect(JSON.parse(call.body)).toEqual({ displayName: ' Ana ' });
  });

  it('relays a validation 400 with its code', async () => {
    reply = () => ({
      status: 400,
      body: JSON.stringify({
        title: 't',
        status: 400,
        detail: 'bad',
        code: 'VALIDATION_ERROR',
        errors: [{ pointer: '/displayName', detail: 'displayName is required' }],
      }),
    });
    const res = await PUT(put({ displayName: '' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('without a session nothing reaches the backend', async () => {
    jar.session = undefined;
    expect((await PUT(put({ displayName: 'Ana' }))).status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });
});
