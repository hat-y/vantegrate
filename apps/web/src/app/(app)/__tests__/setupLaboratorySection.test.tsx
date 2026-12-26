// @vitest-environment node
// Setup › Laboratorio (laboratorio L1): a 404 without the grant, its own page with it.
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
import { LabAgentsPage } from '@/core/setup/laboratory/LabAgentsPage';
import { LabSettingsPage } from '@/core/setup/laboratory/LabSettingsPage';
import { LabTryArcontePage } from '@/core/setup/laboratory/LabTryArcontePage';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[]) {
  stub = await startStubBackend(() => ({
    status: 200,
    body: JSON.stringify({
      user: { email: 'a@b.c', role_key: 'viewer', displayName: 'A', permissions },
      modules: ['arconte', 'vantios', 'sellium-chat'],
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

const page = (item: string, query: Record<string, string> = {}) =>
  SetupItemPage({
    params: Promise.resolve({ section: 'laboratorio', item }),
    searchParams: Promise.resolve(query),
  });

describe.each([
  ['agentes', LabAgentsPage],
  ['ajustes', LabSettingsPage],
])('Laboratorio › %s', (item, component) => {
  it('is a 404 without the grant, even for a setup manager', async () => {
    await start(['setup:manage', 'tool.vantios-models:execute']);
    await expect(page(item)).rejects.toThrow('NOT_FOUND');
  });

  it('opens with the grant', async () => {
    await start(['setup:manage', 'tool.agent-lab:execute']);
    expect(((await page(item)) as React.ReactElement).type).toBe(component);
  });
});

describe('Laboratorio › Agentes › Probar', () => {
  it('opens the agent that can be tried, and the list for any other', async () => {
    await start(['setup:manage', 'tool.agent-lab:execute']);
    const shown = async (agente: string) => ((await page('agentes', { agente })) as React.ReactElement).type;
    expect(await shown('arconte-reading')).toBe(LabTryArcontePage);
    expect(await shown('vantios')).toBe(LabAgentsPage);
  });

  it('is a 404 without the grant', async () => {
    await start(['setup:manage']);
    await expect(page('agentes', { agente: 'arconte-reading' })).rejects.toThrow('NOT_FOUND');
  });
});
