// @vitest-environment node
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

const jar = vi.hoisted(() => ({
  cookies: {} as Record<string, string>,
  path: null as string | null,
}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (jar.cookies[n] !== undefined ? { value: jar.cookies[n] } : undefined),
  }),
  headers: async () => new Headers(jar.path ? { 'x-vantegrate-path': jar.path } : {}),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock('@/core/setup/components/SetupShell', () => ({
  SetupShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/core/setup/registry', () => ({ SETUP_REGISTRY: [] }));
vi.mock('@/core/setup/components/SetupHome', () => ({ SetupHome: () => null }));
vi.mock('@/core/components/ui/TabsIntegration', () => ({
  TabsIntegration: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../AppShell', () => ({ default: () => null }));

import AppLayout from '../layout';
import SetupLayout from '../setup/layout';
import SetupPage from '../setup/page';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(r: Parameters<typeof startStubBackend>[0]) {
  stub = await startStubBackend(r);
  process.env.BACK_URL = stub.url;
}
beforeEach(() => {
  jar.cookies = { vantegrate_session: 'acc' };
  jar.path = null;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const meReply = (
  permissions: string[],
  role_key = 'viewer',
  mustChangePassword = false,
  modules: string[] = [],
) => ({
  status: 200,
  body: JSON.stringify({
    user: {
      email: 'ana@sapsa.com',
      role_key,
      displayName: 'Ana Pérez',
      permissions,
      mustChangePassword,
    },
    modules,
  }),
});

const child = React.createElement('div', null, 'contenido');

describe('Setup layout gate (setup:manage from /me)', () => {
  it('renders Setup for a user holding setup:manage (even with a non-admin role key)', async () => {
    await start(meReply(['setup:manage'], 'viewer'));
    const out = (await SetupLayout({ children: child })) as React.ReactElement<{ children: unknown }>;
    expect(out.props.children).toBe(child);
  });

  it('redirects away from Setup without setup:manage (even with role_key admin)', async () => {
    await start(meReply(['customers:read'], 'admin'));
    await expect(SetupLayout({ children: child })).rejects.toThrow('REDIRECT:/inicio');
  });

  it('fails closed when /me errors', async () => {
    await start({ status: 500, body: '{}' });
    await expect(SetupLayout({ children: child })).rejects.toThrow('REDIRECT:/inicio');
  });

  it('no session: /login', async () => {
    await start(meReply(['setup:manage']));
    jar.cookies = {};
    await expect(SetupLayout({ children: child })).rejects.toThrow('REDIRECT:/login');
  });
});

describe('Setup page gate (client navigation does not re-run the layout)', () => {
  it('the page itself redirects without setup:manage', async () => {
    await start(meReply(['customers:read'], 'admin'));
    await expect(SetupPage()).rejects.toThrow('REDIRECT:/inicio');
  });

  it('the page renders with setup:manage', async () => {
    await start(meReply(['setup:manage'], 'viewer'));
    await expect(SetupPage()).resolves.toBeTruthy();
  });
});

describe('App layout', () => {
  type Shell = React.ReactElement<{
    children: React.ReactElement<{ username: string; profile: string; canManageSetup: boolean }>;
  }>;
  const shellProps = (el: unknown) => (el as Shell).props.children.props;

  it('shows the displayName from /me (the Rust JWT carries none) and the Setup entry only with setup:manage', async () => {
    await start(meReply(['setup:manage'], 'viewer'));
    const admin = shellProps(await AppLayout({ children: child }));
    expect(admin.username).toBe('Ana Pérez');
    expect(admin.profile).toBe('admin');
    expect(admin.canManageSetup).toBe(true);
    await stub.close();

    await start(meReply(['customers:read'], 'admin'));
    const plain = shellProps(await AppLayout({ children: child }));
    expect(plain.profile).not.toBe('admin');
    expect(plain.canManageSetup).toBe(false);
  });

  it('mounts VantiOS only with the vantios licence AND tool.vantios:execute', async () => {
    const mounted = async (permissions: string[], modules: string[]) => {
      await start(meReply(permissions, 'viewer', false, modules));
      const props = shellProps(await AppLayout({ children: child })) as { vantios?: boolean };
      await stub.close();
      return props.vantios;
    };
    expect(await mounted(['tool.vantios:execute'], ['vantios'])).toBe(true);
    // Licensed tenant, user without the grant (even an admin-like one with other tools).
    expect(await mounted(['setup:manage', 'tool.chat-console-read:execute'], ['vantios'])).toBe(
      false,
    );
    // The grant without the licence.
    expect(await mounted(['tool.vantios:execute'], ['arconte'])).toBe(false);
    // A different VantiOS tool is not the use grant.
    expect(await mounted(['tool.vantios-usage:execute'], ['vantios'])).toBe(false);
  });

  it('a rejected session leaves through the refresh/logout redirects', async () => {
    await start({ status: 401, body: '{}' });
    jar.cookies = { vantegrate_session: 'old' };
    await expect(AppLayout({ children: child })).rejects.toThrow('REDIRECT:/api/auth/logout');
  });

  it('fails closed (renders nothing) when /me errors', async () => {
    await start({ status: 500, body: '{}' });
    await expect(AppLayout({ children: child })).rejects.toThrow(/No se pudo cargar tu sesión/);
  });

  describe('temporary password (S29)', () => {
    it('sends every page to the change page', async () => {
      await start(meReply(['setup:manage'], 'viewer', true));
      for (const path of ['/dashboard', '/setup/users?tab=1', '/sellium/orders', '/account/passwords']) {
        jar.path = path;
        await expect(AppLayout({ children: child })).rejects.toThrow('REDIRECT:/account/password');
      }
    });

    it('lets the change page itself render (no redirect loop)', async () => {
      await start(meReply([], 'viewer', true));
      jar.path = '/account/password';
      const out = shellProps(await AppLayout({ children: child }));
      expect(out.username).toBe('Ana Pérez');
    });

    it('does not redirect a user without the flag, whatever the path', async () => {
      await start(meReply([], 'viewer', false));
      jar.path = '/dashboard';
      expect(shellProps(await AppLayout({ children: child })).username).toBe('Ana Pérez');
    });
  });
});
