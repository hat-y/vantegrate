// @vitest-environment jsdom

/**
 * Take/return control and summarize are gated on the `tool.chat-console-*` keys
 * of `/api/auth/me`, fail-closed. The real permissions hook runs; only `fetch`
 * (the `/me` answer) is faked.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { NOW, reply, type Reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));

const { default: HitlControlButton } = await import('../HitlControlButton');
const { default: SummarizeButton } = await import('../SummarizeButton');

const fetchMock = vi.fn();
let me: Reply | 'network-error';

const meWith = (permissions: string[]): Reply => ({ body: { user: { email: 'a@b.test', role_key: 'admin', permissions } } });

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/auth/me') {
      if (me === 'network-error') throw new TypeError('Failed to fetch');
      return reply(me);
    }
    return reply({ status: 404, body: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const hitl = (isHumanInTheLoop: boolean) =>
  renderWithQuery(<HitlControlButton conversationId="c1" isHumanInTheLoop={isHumanInTheLoop} lastMessageDate={NOW} />);

describe('HitlControlButton gate', () => {
  it('offers Tomar with tool.chat-console-take-control:execute', async () => {
    me = meWith(['tool.chat-console-take-control:execute']);
    hitl(false);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Tomar' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('hides Tomar when only the legacy chat:take_control key is granted', async () => {
    me = meWith(['chat:take_control', 'chat:return_control']);
    hitl(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Tomar' })).toBeNull());
  });

  it('offers Devolver only with tool.chat-console-return-control:execute', async () => {
    me = meWith(['tool.chat-console-take-control:execute']);
    hitl(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Devolver' })).toBeNull());
    cleanup();
    me = meWith(['tool.chat-console-return-control:execute']);
    hitl(true);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Devolver' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('fails closed with no permissions at all (empty set is not a grant)', async () => {
    me = meWith([]);
    hitl(false);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Tomar' })).toBeNull());
  });

  it('fails closed when /me cannot be read', async () => {
    me = 'network-error';
    hitl(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Tomar' })).toBeNull());
  });

  it('fails closed on a /me error status', async () => {
    me = { status: 500, body: { error: 'x' } };
    hitl(false);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Tomar' })).toBeNull());
  });

  it('stays hidden while /me is loading (never flashes Tomar before permissions resolve)', async () => {
    let resolveMe!: (res: ReturnType<typeof reply>) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise<ReturnType<typeof reply>>((resolve) => { resolveMe = resolve; }),
    );
    hitl(false);
    expect(screen.queryByRole('button', { name: 'Tomar' })).toBeNull();
    resolveMe(reply(meWith(['tool.chat-console-take-control:execute'])));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Tomar' }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('SummarizeButton gate', () => {
  const summarize = () => renderWithQuery(<SummarizeButton conversationId="c1" />);

  it('shows Resumir con IA with tool.chat-console-summarize:execute', async () => {
    me = meWith(['tool.chat-console-read:execute', 'tool.chat-console-summarize:execute']);
    summarize();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Resumir con IA' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('hides it from who only reads the console', async () => {
    me = meWith(['tool.chat-console-read:execute']);
    summarize();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resumir con IA' })).toBeNull());
  });

  it('hides it with only the legacy chat:read key', async () => {
    me = meWith(['chat:read']);
    summarize();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resumir con IA' })).toBeNull());
  });

  it('fails closed when /me cannot be read', async () => {
    me = 'network-error';
    summarize();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resumir con IA' })).toBeNull());
  });
});
