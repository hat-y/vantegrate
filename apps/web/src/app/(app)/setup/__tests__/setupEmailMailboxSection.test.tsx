// @vitest-environment node
// Setup › Correo: a 404 without the grant, its own page with it, and setup:manage still required.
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
vi.mock('@/core/setup/components/SetupShell', () => ({
  SetupShell: ({ children }: { children: React.ReactNode }) => children,
}));

import SetupItemPage from '../[section]/[item]/page';
import { EmailMailboxesPage } from '@/core/setup/components/EmailMailboxesPage';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[], modules: string[] = []) {
  stub = await startStubBackend(() => ({
    status: 200,
    body: JSON.stringify({
      user: { email: 'a@b.c', role_key: 'viewer', displayName: 'A', permissions },
      modules,
    }),
  }));
  process.env.BACK_URL = stub.url;
}
beforeEach(() => {
  jar.cookies = { vantegrate_session: 'acc' };
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const item = () =>
  SetupItemPage({
    params: Promise.resolve({ section: 'administracion', item: 'correo' }),
    searchParams: Promise.resolve({}),
  });
const GRANT = 'tool.email-mailbox:execute';

describe('Correo page', () => {
  it('is a 404 without the grant, even for a setup manager', async () => {
    await start(['setup:manage']);
    await expect(item()).rejects.toThrow('NOT_FOUND');
  });

  it('opens with the grant and no module licence', async () => {
    await start(['setup:manage', GRANT]);
    expect(((await item()) as React.ReactElement).type).toBe(EmailMailboxesPage);
  });

  it('needs setup:manage: the grant alone redirects to /inicio', async () => {
    await start([GRANT]);
    await expect(item()).rejects.toThrow('REDIRECT:/inicio');
  });
});
