// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string>, path: undefined as string | undefined }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (jar.cookies[n] !== undefined ? { value: jar.cookies[n] } : undefined),
  }),
  headers: async () =>
    new Headers(jar.path ? { 'x-vantegrate-path': jar.path } : {}),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

import { canManageSetup, fetchMe, redirectWithoutSession, requireSetupManage } from '../me';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
beforeEach(() => {
  jar.cookies = { vantegrate_session: 'acc' };
  jar.path = undefined;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const me = (permissions: unknown) => ({
  status: 200,
  body: JSON.stringify({
    user: { email: 'a@b.co', role_key: 'viewer', displayName: 'Ana', permissions },
    modules: [],
  }),
});

describe('fetchMe / canManageSetup', () => {
  it('setup:manage from /api/v1/auth/me opens the gate', async () => {
    await start(me(['customers:read', 'setup:manage']));
    const result = await fetchMe();
    expect(result).toMatchObject({ kind: 'ok', user: { displayName: 'Ana' } });
    expect(canManageSetup(result)).toBe(true);
    expect(stub.requests[0].url).toBe('/api/v1/auth/me');
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=acc');
  });

  it('without setup:manage the gate stays closed, whatever the role key says', async () => {
    await start(me(['customers:read']));
    expect(canManageSetup(await fetchMe())).toBe(false);
  });

  it('no session cookie: no-session, backend not called', async () => {
    await start(me([]));
    jar.cookies = {};
    expect(await fetchMe()).toEqual({ kind: 'no-session' });
    expect(stub.requests).toEqual([]);
  });

  it('401 -> rejected; 500 / malformed / unreachable -> error (fail-closed, never an empty ok)', async () => {
    await start({ status: 401, body: '{}' });
    expect(await fetchMe()).toEqual({ kind: 'rejected' });
    await stub.close();

    await start({ status: 500, body: '{}' });
    expect(await fetchMe()).toEqual({ kind: 'error' });
    await stub.close();

    await start(me('setup:manage'));
    const malformed = await fetchMe();
    expect(malformed).toEqual({ kind: 'error' });
    expect(canManageSetup(malformed)).toBe(false);
    await stub.close();

    await start({ status: 200, body: '{"user":{"permissions":["setup:manage"]}}' });
    expect(canManageSetup(await fetchMe())).toBe(false);

    process.env.BACK_URL = 'http://127.0.0.1:1';
    expect(await fetchMe()).toEqual({ kind: 'error' });
  });
});

describe('redirectWithoutSession', () => {
  it('no session -> /login', async () => {
    await expect(redirectWithoutSession({ kind: 'no-session' })).rejects.toThrow('REDIRECT:/login');
  });

  it('rejected with a refresh cookie -> refresh round trip back to the requested path', async () => {
    jar.cookies = { vantegrate_session: 'old', vantegrate_refresh: 'r' };
    jar.path = '/setup/users?x=1';
    await expect(redirectWithoutSession({ kind: 'rejected' })).rejects.toThrow(
      `REDIRECT:/api/auth/refresh?next=${encodeURIComponent('/setup/users?x=1')}`,
    );
  });

  it('rejected right after a refresh (marker) or without a refresh cookie -> logout, no loop', async () => {
    jar.cookies = { vantegrate_session: 'old', vantegrate_refresh: 'r', vantegrate_refreshed: '1' };
    await expect(redirectWithoutSession({ kind: 'rejected' })).rejects.toThrow('REDIRECT:/api/auth/logout');
    jar.cookies = { vantegrate_session: 'old' };
    await expect(redirectWithoutSession({ kind: 'rejected' })).rejects.toThrow('REDIRECT:/api/auth/logout');
  });
});

describe('«Ver como» in /me and the page refresh gate', () => {
  it('actingAs from /me reaches the layout; an ordinary session has none', async () => {
    await start({
      status: 200,
      body: JSON.stringify({
        user: { email: 'a@b.co', displayName: 'Ana', permissions: [] },
        modules: [],
        actingAs: { adminDisplayName: 'Root', userDisplayName: 'Ana' },
      }),
    });
    expect(await fetchMe()).toMatchObject({ kind: 'ok', actingAs: { adminDisplayName: 'Root', userDisplayName: 'Ana' } });
    await stub.close();
    await start(me([]));
    expect(await fetchMe()).toMatchObject({ kind: 'ok', actingAs: null });
  });

  it('a refused view token goes through the refresh route (it renews or ends the view), not to logout', async () => {
    jar.cookies = { vantegrate_session: 'view', vantegrate_login_as: 'u1' };
    jar.path = '/inicio';
    await expect(redirectWithoutSession({ kind: 'rejected' })).rejects.toThrow(
      'REDIRECT:/api/auth/refresh?next=%2Finicio',
    );
  });
});

describe('requireSetupManage', () => {
  it.each([500, 503])('a /me %s is an error to retry, not a redirect', async (status) => {
    await start({ status, body: '{}' });
    await expect(requireSetupManage()).rejects.toThrow('No se pudo cargar tu sesión.');
  });

  it('a network failure is an error to retry', async () => {
    await start({ status: 200, body: '{}' });
    await stub.close();
    await expect(requireSetupManage()).rejects.toThrow('No se pudo cargar tu sesión.');
  });

  it('a /me 403 still redirects away', async () => {
    await start({ status: 403, body: '{}' });
    await expect(requireSetupManage()).rejects.toThrow('REDIRECT:/inicio');
  });

  it('keeps the redirect for a person without setup:manage and passes one with it', async () => {
    await start(me([]));
    await expect(requireSetupManage()).rejects.toThrow('REDIRECT:/inicio');
    await stub.close();
    await start(me(['setup:manage']));
    await expect(requireSetupManage()).resolves.toBeUndefined();
  });
});
