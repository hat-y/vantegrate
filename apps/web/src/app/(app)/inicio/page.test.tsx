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
}));

import InicioPage from './page';
import { SinAplicaciones } from './SinAplicaciones';

type Nav = { slug: string; tabs: string[] }[];
let stub: Awaited<ReturnType<typeof startStubBackend>>;

async function backend(opts: { permissions?: string[]; defaultAppSlug?: string | null; nav: Nav }) {
  stub = await startStubBackend((req) => {
    if (req.url.startsWith('/api/v1/auth/me')) {
      return {
        body: JSON.stringify({
          user: {
            email: 'ana@acme.test',
            displayName: 'Ana',
            permissions: opts.permissions ?? [],
            mustChangePassword: false,
          },
          modules: [],
          defaultAppSlug: opts.defaultAppSlug ?? null,
        }),
      };
    }
    if (req.url.startsWith('/api/v1/navigation')) {
      return {
        body: JSON.stringify({
          apps: opts.nav.map((a, i) => ({
            slug: a.slug,
            label: a.slug,
            sortOrder: i,
            tabs: a.tabs.map((t, j) => ({ slug: t, label: t, sortOrder: j, defaultOn: true })),
          })),
        }),
      };
    }
    return { status: 404 };
  });
  process.env.BACK_URL = stub.url;
}

const NAV: Nav = [
  { slug: 'sellium', tabs: ['panel', 'chat-console'] },
  { slug: 'arconte', tabs: ['estadisticas'] },
];

async function landing(): Promise<string> {
  try {
    const out = await InicioPage();
    return `RENDER:${JSON.stringify(out)}`;
  } catch (e) {
    return (e as Error).message;
  }
}

beforeEach(() => {
  jar.cookies = { vantegrate_session: 'acc' };
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

describe('/inicio decides the landing app', () => {
  it('(a) goes to the last app used when the user still sees it', async () => {
    jar.cookies.vantegrate_last_app = 'arconte';
    await backend({ nav: NAV, defaultAppSlug: 'sellium' });
    expect(await landing()).toBe('REDIRECT:/arconte/estadisticas');
  });

  it('(b) without a last app, goes to the group default app from /me', async () => {
    await backend({ nav: NAV, defaultAppSlug: 'arconte' });
    expect(await landing()).toBe('REDIRECT:/arconte/estadisticas');
  });

  it('(b) a last-used app the user cannot see is ignored in favour of the default', async () => {
    jar.cookies.vantegrate_last_app = 'bravik-oculta';
    await backend({ nav: NAV, defaultAppSlug: 'arconte' });
    expect(await landing()).toBe('REDIRECT:/arconte/estadisticas');
  });

  it('(c) with nothing remembered and no default, goes to the first app of the navigation', async () => {
    await backend({ nav: NAV });
    expect(await landing()).toBe('REDIRECT:/sellium/panel');
  });

  it('(d) with no visible apps renders "sin aplicaciones" (no redirect)', async () => {
    await backend({ nav: [] });
    const out = (await InicioPage()) as React.ReactElement<{ canManageSetup: boolean }>;
    expect(out.type).toBe(SinAplicaciones);
    expect(out.props.canManageSetup).toBe(false);
  });

  it('(d) passes setup:manage so admins get the Configuración button', async () => {
    await backend({ nav: [], permissions: ['setup:manage'] });
    const out = (await InicioPage()) as React.ReactElement<{ canManageSetup: boolean }>;
    expect(out.props.canManageSetup).toBe(true);
  });

  it('a malformed last-app cookie does not break the landing', async () => {
    jar.cookies.vantegrate_last_app = '%E0%A4%A';
    await backend({ nav: NAV });
    expect(await landing()).toBe('REDIRECT:/sellium/panel');
  });
});
