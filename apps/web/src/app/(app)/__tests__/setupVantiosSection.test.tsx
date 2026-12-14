// @vitest-environment node
// The VantiOS Setup entries: only tenants holding the `vantios` licence see the VantiOS group in
// Administración (sidebar and pages), its items (General, Consumo y topes and Instrucciones por
// cliente, plus Modelos only for an account holding the models grant, S26) open their
// pages, and every one of them needs `setup:manage` (S22).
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
import { setupSectionsFor } from '@/core/setup/sections';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(modules: string[], permissions: string[] = ['setup:manage']) {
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

const item = (id: string) =>
  SetupItemPage({
    params: Promise.resolve({ section: 'administracion', item: id }),
    searchParams: Promise.resolve({}),
  });

const MODELS_GRANT = 'tool.vantios-models:execute';
const CONVERSATIONS_GRANT = 'tool.vantios-conversations:execute';

function vantiosGroup(modules: string[], permissions: string[] = []) {
  const admin = setupSectionsFor(modules, permissions).find((s) => s.ID === 'administracion');
  return admin?.groups?.find((g) => g.ID === 'vantios');
}

describe('setupSectionsFor and VantiOS', () => {
  it('adds the VantiOS group to Administración only with the vantios licence', () => {
    expect(vantiosGroup([])).toBeUndefined();
    expect(vantiosGroup(['arconte'])).toBeUndefined();
    const group = vantiosGroup(['vantios'], ['setup:manage']);
    expect(group?.LABEL).toBe('VantiOS');
    // Without the models grant in /me: no Modelos.
    expect(group?.items.map((i) => [i.ID, i.LABEL])).toEqual([
      ['vantios', 'General'],
      ['vantios-consumo', 'Consumo y topes'],
      ['vantios-instrucciones', 'Instrucciones por cliente'],
    ]);
  });

  it('lists Modelos only when /me has the models grant, in its place', () => {
    const withGrant = vantiosGroup(['vantios'], ['setup:manage', MODELS_GRANT]);
    expect(withGrant?.items.map((i) => [i.ID, i.LABEL])).toEqual([
      ['vantios', 'General'],
      ['vantios-modelos', 'Modelos'],
      ['vantios-consumo', 'Consumo y topes'],
      ['vantios-instrucciones', 'Instrucciones por cliente'],
    ]);
    // Not calling with permissions at all is the same as holding none (fail-closed).
    expect(setupSectionsFor(['vantios']).flatMap((s) => s.groups ?? []).flatMap((g) => g.items.map((i) => i.ID))).not.toContain('vantios-modelos');
    // The grant without the licence shows nothing of VantiOS.
    expect(vantiosGroup([], [MODELS_GRANT])).toBeUndefined();
    // Another permission does not stand in for it.
    expect(vantiosGroup(['vantios'], ['setup:manage', 'tool.vantios:execute'])?.items.map((i) => i.ID)).not.toContain('vantios-modelos');
  });

  it('lists Conversaciones last and only when /me has the conversations grant (S27)', () => {
    const withGrant = vantiosGroup(['vantios'], ['setup:manage', CONVERSATIONS_GRANT]);
    expect(withGrant?.items.map((i) => [i.ID, i.LABEL])).toEqual([
      ['vantios', 'General'],
      ['vantios-consumo', 'Consumo y topes'],
      ['vantios-instrucciones', 'Instrucciones por cliente'],
      ['vantios-conversaciones', 'Conversaciones'],
    ]);
    const both = vantiosGroup(['vantios'], ['setup:manage', MODELS_GRANT, CONVERSATIONS_GRANT]);
    expect(both?.items.map((i) => i.ID)).toEqual([
      'vantios',
      'vantios-modelos',
      'vantios-consumo',
      'vantios-instrucciones',
      'vantios-conversaciones',
    ]);
    // The grant without the licence shows nothing; the models grant does not stand in for it.
    expect(vantiosGroup([], [CONVERSATIONS_GRANT])).toBeUndefined();
    expect(vantiosGroup(['vantios'], ['setup:manage', MODELS_GRANT])?.items.map((i) => i.ID)).not.toContain(
      'vantios-conversaciones',
    );
  });

  it('keeps the other Administración groups unchanged', () => {
    const ids = (m: string[]) =>
      setupSectionsFor(m)
        .find((s) => s.ID === 'administracion')
        ?.groups?.map((g) => g.ID);
    expect(ids(['vantios'])).toEqual([...(ids([]) ?? []), 'vantios']);
  });
});

const VANTIOS_ITEMS = ['vantios', 'vantios-consumo', 'vantios-instrucciones'];

describe('VantiOS Setup pages', () => {
  it('are not found without the licence', async () => {
    await start(['arconte']);
    for (const id of VANTIOS_ITEMS) await expect(item(id)).rejects.toThrow('NOT_FOUND');
  });

  it('open with the licence, each one its own page', async () => {
    await start(['vantios']);
    const pages = new Set<unknown>();
    for (const id of VANTIOS_ITEMS) {
      const page = (await item(id)) as React.ReactElement;
      expect(page).toBeTruthy();
      pages.add(page.type);
    }
    expect(pages.size).toBe(3);
  });

  it('Modelos is a 404 for an account with setup:manage but without the models grant, even with the licence', async () => {
    await start(['vantios'], ['setup:manage', 'tool.vantios:execute']);
    await expect(item('vantios-modelos')).rejects.toThrow('NOT_FOUND');
  });

  it('Modelos opens for an account with the models grant and only that page changes', async () => {
    await start(['vantios'], ['setup:manage', MODELS_GRANT]);
    const models = (await item('vantios-modelos')) as React.ReactElement;
    const usage = (await item('vantios-consumo')) as React.ReactElement;
    expect(models).toBeTruthy();
    expect(models.type).not.toBe(usage.type);
    // The consumption page is told whether the account may follow the link to Modelos.
    expect((usage.props as { canChooseModels: boolean }).canChooseModels).toBe(true);
    await stub.close();
    await start(['vantios'], ['setup:manage']);
    expect(((await item('vantios-consumo')) as React.ReactElement).props).toMatchObject({ canChooseModels: false });
  });

  it('Modelos needs setup:manage too: the grant alone redirects to /inicio', async () => {
    await start(['vantios'], [MODELS_GRANT]);
    await expect(item('vantios-modelos')).rejects.toThrow('REDIRECT:/inicio');
  });

  it('Conversaciones is a 404 without its grant and opens with it, on its own page (S27)', async () => {
    await start(['vantios'], ['setup:manage', MODELS_GRANT]);
    await expect(item('vantios-conversaciones')).rejects.toThrow('NOT_FOUND');
    await stub.close();
    await start(['vantios'], ['setup:manage', CONVERSATIONS_GRANT]);
    const page = (await item('vantios-conversaciones')) as React.ReactElement;
    const usage = (await item('vantios-consumo')) as React.ReactElement;
    expect(page).toBeTruthy();
    expect(page.type).not.toBe(usage.type);
  });

  it('Conversaciones needs setup:manage too: the grant alone redirects to /inicio', async () => {
    await start(['vantios'], [CONVERSATIONS_GRANT]);
    await expect(item('vantios-conversaciones')).rejects.toThrow('REDIRECT:/inicio');
  });

  it('need setup:manage: a user without it is sent away from every page', async () => {
    await start(['vantios'], []);
    for (const id of [...VANTIOS_ITEMS, 'vantios-modelos']) await expect(item(id)).rejects.toThrow('REDIRECT:/inicio');
  });
});
