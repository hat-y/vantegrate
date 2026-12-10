// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationDto } from '@vantegrate/api-types';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import { GET } from '../route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const nav: NavigationDto = {
  apps: [
    {
      slug: 'sellium',
      label: 'Sellium',
      sortOrder: 1,
      tabs: [
        {
          slug: 'chat-console',
          label: 'Chat',
              componentKey: 'ChatConsolePage',
          config: {},
          sortOrder: 1,
          defaultOn: true,
        },
      ],
    },
  ],
};

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u1' }, 'test-secret');
});

afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const call = () =>
  GET(
    new Request('http://localhost:3000/api/navigation', {
      headers: { host: 'acme.localhost:3000' },
    }) as never,
  );

describe('GET /api/navigation (BFF over /api/v1/navigation)', () => {
  it('relays the Rust payload with the tenant Host and the session cookie', async () => {
    stub = await startStubBackend({ body: JSON.stringify(nav) });
    process.env.BACK_URL = stub.url;
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(nav);
    expect(stub.requests).toHaveLength(1);
    const seen = stub.requests[0];
    expect(seen.method).toBe('GET');
    expect(seen.url).toBe('/api/v1/navigation');
    expect(seen.headers.host).toBe('acme.localhost:3000');
    expect(seen.headers.cookie).toBe(`vantegrate_session=${encodeURIComponent(jar.session!)}`);
  });

  it('answers 401 without a session and never calls the backend', async () => {
    stub = await startStubBackend({ body: JSON.stringify(nav) });
    process.env.BACK_URL = stub.url;
    jar.session = undefined;
    const res = await call();
    expect(res.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });

  it('relays a backend error status instead of an empty or static navigation', async () => {
    stub = await startStubBackend({
      status: 500,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Internal', status: 500, detail: 'boom', code: 'INTERNAL' }),
    });
    process.env.BACK_URL = stub.url;
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('apps');
  });
});
