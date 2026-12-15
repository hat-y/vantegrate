// @vitest-environment node
// Old Setup URLs keep working after the regrouping (T3): live items open, retired ones redirect.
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
import SetupSectionPage from '../[section]/page';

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
const landing = (section: string) => SetupSectionPage({ params: Promise.resolve({ section }) });

describe('legacy Setup URLs', () => {
  it('sends the old section landings to /setup', async () => {
    await expect(landing('administracion')).rejects.toThrow('REDIRECT:/setup');
    await expect(landing('agentes')).rejects.toThrow('REDIRECT:/setup');
  });

  it('keeps a section that does not exist (or is not licensed) as a 404', async () => {
    await expect(landing('arconte')).rejects.toThrow('NOT_FOUND');
    await expect(landing('nada')).rejects.toThrow('NOT_FOUND');
  });

  it('sends the retired Agentes placeholders to /setup', async () => {
    for (const id of ['modelos', 'plantillas', 'herramientas']) {
      await expect(item('agentes', id)).rejects.toThrow('REDIRECT:/setup');
    }
  });

  it('still opens live items and 404s unknown ones', async () => {
    await expect(item('administracion', 'users')).resolves.toBeTruthy();
    await expect(item('administracion', 'nada')).rejects.toThrow('NOT_FOUND');
  });
});
