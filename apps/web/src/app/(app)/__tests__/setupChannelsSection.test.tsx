// @vitest-environment node
// Setup › Sellium › Canales: a 404 without its grant or licence; the page learns which other grants
// the person holds.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (n === 'vantegrate_session' ? { value: 'acc' } : undefined),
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
import { CanalesPage } from '@/core/modules/sellium/setup/channels/CanalesPage';

let stub: Awaited<ReturnType<typeof startStubBackend>>;
async function start(permissions: string[], modules = ['sellium-chat']) {
  stub = await startStubBackend(() => ({
    status: 200,
    body: JSON.stringify({
      user: { email: 'a@b.c', role_key: 'viewer', displayName: 'A', permissions },
      modules,
    }),
  }));
  process.env.BACK_URL = stub.url;
}
beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub?.close();
});

const page = () =>
  SetupItemPage({
    params: Promise.resolve({ section: 'sellium', item: 'canales' }),
    searchParams: Promise.resolve({}),
  }) as Promise<React.ReactElement>;
const GRANT = 'tool.sellium-channels:execute';

describe('Canales page', () => {
  it('is a 404 without its grant or without the chat licence', async () => {
    await start(['setup:manage']);
    await expect(page()).rejects.toThrow('NOT_FOUND');
    await stub.close();
    await start(['setup:manage', GRANT], ['sellium-orders']);
    await expect(page()).rejects.toThrow('NOT_FOUND');
  });

  it('tells the page whether keys may be used and messages read', async () => {
    await start(['setup:manage', GRANT]);
    const plain = await page();
    expect(plain.type).toBe(CanalesPage);
    expect(plain.props).toEqual({ canUseKeys: false, canReadMessages: false });
    await stub.close();
    await start(['setup:manage', GRANT, 'tool.external-credentials:execute', 'tool.chat-console-read:execute']);
    expect((await page()).props).toEqual({ canUseKeys: true, canReadMessages: true });
  });
});
