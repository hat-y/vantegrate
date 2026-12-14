// @vitest-environment node
import React from 'react';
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

import SetupItemPage from '../setup/[section]/[item]/page';
import { UsersPage } from '@/core/setup/components/UsersPage';
import { NavigationAdminPage } from '@/core/setup/components/NavigationAdminPage';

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

describe('/setup/[section]/[item]', () => {
  it('renders the navigation admin page for administracion/navegacion', async () => {
    const el = (await SetupItemPage({
      params: Promise.resolve({ section: 'administracion', item: 'navegacion' }),
      searchParams: Promise.resolve({}),
    })) as React.ReactElement;
    expect(el.type).toBe(NavigationAdminPage);
  });

  it('renders the users page for administracion/users', async () => {
    const el = (await SetupItemPage({
      params: Promise.resolve({ section: 'administracion', item: 'users' }),
      searchParams: Promise.resolve({}),
    })) as React.ReactElement;
    expect(el.type).toBe(UsersPage);
  });
});
