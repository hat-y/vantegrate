// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@vantegrate/api-types';
import {
  startStubBackend,
  type StubReply,
  type StubRequest,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as route from '../route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const me = vi.hoisted(() => ({ reply: undefined as undefined | { status: number; body: string } }));
const meBody = (permissions: string[]): MeResponse => ({
  user: { email: 'ana@acme.test', role_key: 'admin', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const asAdmin = () => ({ status: 200, body: JSON.stringify(meBody(['setup:manage'])) });
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

async function up(inner: (r: StubRequest) => StubReply = () => ({ body: '{}' })) {
  stub = await startStubBackend((r) => (r.url === ME_URL ? (me.reply ?? asAdmin()) : inner(r)));
  process.env.BACK_URL = stub.url;
}

const call = (method: string, path: string, body?: string) =>
  route[method as 'GET' | 'PUT' | 'POST'](
    new Request(`http://localhost:3000/api/setup/vantios/${path}`, { method, body }) as never,
    { params: Promise.resolve({ path: path.split('/') }) },
  );

beforeEach(() => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
});
afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

describe('/api/setup/vantios/*', () => {
  it('proxies settings reads and writes to /api/v1/admin/vantios with the session cookie', async () => {
    await up(() => ({ body: '{"enabled":true}' }));
    const get = await call('GET', 'settings');
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ enabled: true });
    await call('PUT', 'settings', '{"enabled":false}');
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/vantios/settings',
      'PUT /api/v1/admin/vantios/settings',
    ]);
    expect(upstream()[1].body).toBe('{"enabled":false}');
    expect(upstream()[0].headers.cookie).toBe(`vantegrate_session=${jar.session}`);
  });

  it('relays the profile routes: publish, versions, restore, review, diff, usage', async () => {
    await up();
    await call('POST', 'publish');
    await call('GET', 'versions/7');
    await call('POST', 'versions/7/restore');
    await call('POST', 'draft/review');
    await call('GET', 'draft/diff');
    await call('GET', 'usage');
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST /api/v1/admin/vantios/publish',
      'GET /api/v1/admin/vantios/versions/7',
      'POST /api/v1/admin/vantios/versions/7/restore',
      'POST /api/v1/admin/vantios/draft/review',
      'GET /api/v1/admin/vantios/draft/diff',
      'GET /api/v1/admin/vantios/usage',
    ]);
  });

  it('relays the read-only actions catalogue and refuses writing it', async () => {
    await up(() => ({ body: '[]' }));
    const get = await call('GET', 'actions');
    expect(get.status).toBe(200);
    const put = await call('PUT', 'actions', '[]');
    expect(put.status).toBe(405);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/vantios/actions',
    ]);
  });

  it('relays the read-only model catalogue and refuses writing it', async () => {
    await up(() => ({ body: '{"source":"openrouter","models":[]}' }));
    const get = await call('GET', 'models');
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ source: 'openrouter', models: [] });
    expect((await call('PUT', 'models', '{}')).status).toBe(405);
    expect((await call('POST', 'models')).status).toBe(405);
    expect((await call('GET', 'models/extra')).status).toBe(404);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/vantios/models',
    ]);
  });

  it('relays the models-settings read and write (platform grant) and nothing around them', async () => {
    await up(() => ({ body: '{"standardModel":"a","lightModel":"b"}' }));
    const get = await call('GET', 'models-settings');
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ standardModel: 'a', lightModel: 'b' });
    const put = await call('PUT', 'models-settings', '{"standardModel":"c","lightModel":"d"}');
    expect(put.status).toBe(200);
    expect((await call('POST', 'models-settings', '{}')).status).toBe(405);
    expect((await call('GET', 'models-settings/extra')).status).toBe(404);
    expect(upstream().map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/v1/admin/vantios/models-settings',
      'PUT /api/v1/admin/vantios/models-settings',
    ]);
    expect(upstream()[1].body).toBe('{"standardModel":"c","lightModel":"d"}');
  });

  it('keeps the RFC 9457 field errors of a 422 for the form', async () => {
    await up(() => ({
      status: 422,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({
        type: 'urn:vantegrate:problem:validation-error',
        title: 'Validation failed',
        status: 422,
        detail: 'Revisá los campos.',
        code: 'VALIDATION_ERROR',
        errors: [{ pointer: '/displayName', detail: 'El nombre es obligatorio.' }],
      }),
    }));
    const res = await call('PUT', 'settings', '{}');
    expect(res.status).toBe(422);
    const body = (await res.json()) as { errors: { pointer: string; detail: string }[] };
    expect(body.errors).toEqual([{ pointer: '/displayName', detail: 'El nombre es obligatorio.' }]);
  });

  it('is fail-closed: 403 without setup:manage and no upstream call', async () => {
    await up();
    me.reply = { status: 200, body: JSON.stringify(meBody(['orders:read'])) };
    expect((await call('GET', 'settings')).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('answers 404 for routes that are not part of Setup and 405 for a wrong method', async () => {
    await up();
    expect((await call('GET', 'other/thing')).status).toBe(404);
    expect((await call('GET', 'versions/../settings')).status).toBe(404);
    expect((await call('GET', 'publish')).status).toBe(405);
    expect((await call('PUT', 'usage', '{}')).status).toBe(405);
    expect(upstream()).toHaveLength(0);
  });
});
