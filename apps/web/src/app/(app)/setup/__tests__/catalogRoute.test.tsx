// @vitest-environment node
// «Catálogo de permisos» (T6) is a real Setup item: its URL opens the page, not a 404.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (jar.cookies[n] !== undefined ? { value: jar.cookies[n] } : undefined),
  }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

import SetupItemPage from '../[section]/[item]/page';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
beforeEach(async () => {
  jar.cookies = { vantegrate_session: 'acc' };
  stub = await startStubBackend(() => ({
    status: 200,
    body: JSON.stringify({
      user: { email: 'a@b.c', role_key: 'viewer', displayName: 'A', permissions: ['setup:manage'] },
      modules: [],
    }),
  }));
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

const item = (section: string, id: string) =>
  SetupItemPage({
    params: Promise.resolve({ section, item: id }),
    searchParams: Promise.resolve({}),
  });

describe('Setup item: Catálogo de permisos', () => {
  it('opens at /setup/administracion/permission-catalog', async () => {
    await expect(item('administracion', 'permission-catalog')).resolves.toBeTruthy();
  });
});
