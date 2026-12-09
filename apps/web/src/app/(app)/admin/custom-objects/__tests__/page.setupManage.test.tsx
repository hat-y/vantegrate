// @vitest-environment node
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
}));
vi.mock('@/custom/lib/customObjectsAdmin', () => ({ listAdminObjectsService: async () => [] }));
vi.mock('@/custom/components/admin/AdminCustomObjectsPanel', () => ({ default: () => null }));

import Page from '../page';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
const meBody = (permissions: string[]) =>
  JSON.stringify({
    user: { email: 'a@b.co', role_key: 'admin', displayName: 'Ana', permissions },
    modules: [],
  });

beforeEach(() => {
  jar.cookies = { vantegrate_session: 'acc' };
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

describe('AdminCustomObjectsPage setup:manage gate (Rust /api/v1/auth/me)', () => {
  it('redirects to /dashboard without setup:manage, even if the role key says admin', async () => {
    stub = await startStubBackend({ status: 200, body: meBody(['customers:read']) });
    process.env.BACK_URL = stub.url;
    await expect(Page()).rejects.toThrow('REDIRECT:/dashboard');
    expect(stub.requests[0].url).toBe('/api/v1/auth/me');
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=acc');
  });

  it('redirects to /login with no session cookie', async () => {
    stub = await startStubBackend({ status: 200, body: meBody(['setup:manage']) });
    process.env.BACK_URL = stub.url;
    jar.cookies = {};
    await expect(Page()).rejects.toThrow('REDIRECT:/login');
  });

  it('renders with setup:manage', async () => {
    stub = await startStubBackend({ status: 200, body: meBody(['setup:manage']) });
    process.env.BACK_URL = stub.url;
    const el = await Page();
    expect(el).toBeTruthy();
  });
});
