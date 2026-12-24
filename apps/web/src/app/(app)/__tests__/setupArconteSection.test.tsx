// @vitest-environment node
// The Arconte Setup section: only tenants holding the `arconte` licence see it (sidebar and
// pages), and its items open the settings page.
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

import SetupItemPage from '../setup/[section]/[item]/page';
import SetupSectionPage from '../setup/[section]/page';
import SetupLayout from '../setup/layout';
import ArconteSetupPage from '@/core/modules/arconte/components/ArconteSetupPage';
import { setupSectionsFor } from '@/core/setup/sections';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(modules: string[], permissions = ['setup:manage']) {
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

const item = (section: string, id: string) =>
  SetupItemPage({
    params: Promise.resolve({ section, item: id }),
    searchParams: Promise.resolve({}),
  });

describe('setupSectionsFor', () => {
  it('adds Arconte, with its items, only with the licence', () => {
    expect(setupSectionsFor([]).map((s) => s.ID)).not.toContain('arconte');
    expect(setupSectionsFor(['sellium']).map((s) => s.ID)).not.toContain('arconte');
    const licensed = setupSectionsFor(['arconte']);
    const arconte = licensed.find((s) => s.ID === 'arconte')!;
    expect(arconte.LABEL).toBe('Arconte');
    expect(arconte.items.map((i) => i.ID)).toEqual([
      'resumen',
      'canales',
      'lectura',
      'alertas',
      'consumo',
    ]);
    expect(licensed.map((s) => s.ID)).toEqual(expect.arrayContaining(['administracion', 'agentes']));
  });
});

describe('/setup with the Arconte licence', () => {
  it('gives the Setup shell the Arconte section', async () => {
    await start(['arconte']);
    const out = (await SetupLayout({ children: null })) as React.ReactElement<{ sections: { ID: string }[] }>;
    expect(out.props.sections.map((s) => s.ID)).toContain('arconte');
  });

  it('does not give it to an unlicensed tenant, and its pages are not found', async () => {
    await start([]);
    const out = (await SetupLayout({ children: null })) as React.ReactElement<{ sections: { ID: string }[] }>;
    expect(out.props.sections.map((s) => s.ID)).not.toContain('arconte');
    await expect(item('arconte', 'lectura')).rejects.toThrow('NOT_FOUND');
    await expect(
      SetupSectionPage({ params: Promise.resolve({ section: 'arconte' }) }),
    ).rejects.toThrow('NOT_FOUND');
  });

  it('opens the spend of Arconte and of the company on their own pages', async () => {
    await start(['arconte']);
    expect(((await item('arconte', 'consumo')) as React.ReactElement).props).toEqual({ app: 'arconte' });
    expect(((await item('aplicaciones', 'consumo')) as React.ReactElement).props).toMatchObject({
      modules: ['arconte'],
      canChooseModels: false,
    });
  });

  it('opens each item as the settings page of its view, editable', async () => {
    await start(['arconte']);
    for (const view of ['canales', 'lectura', 'alertas']) {
      const el = (await item('arconte', view)) as React.ReactElement<{ view: string; canManage: boolean }>;
      expect(el.type).toBe(ArconteSetupPage);
      expect(el.props.view).toBe(view);
      expect(el.props.canManage).toBe(true);
    }
    await expect(item('arconte', 'fiscal')).rejects.toThrow('REDIRECT:/setup/arconte/lectura');
    await expect(item('arconte', 'pantallas')).rejects.toThrow('REDIRECT:/setup/arconte/canales');
    await expect(item('arconte', 'nada')).rejects.toThrow('NOT_FOUND');
    await expect(item('arconte', 'preguntas')).rejects.toThrow('REDIRECT:/setup/arconte/canales');
  });

  it('keeps the setup:manage gate: without it the page redirects away', async () => {
    await start(['arconte'], []);
    await expect(item('arconte', 'lectura')).rejects.toThrow('REDIRECT:/inicio');
    await expect(SetupLayout({ children: null })).rejects.toThrow('REDIRECT:/inicio');
  });
});
