// @vitest-environment jsdom

/**
 * The reply box and the rating stars are gated on tool.chat-console-send:execute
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

const { default: MessageComposer } = await import('../MessageComposer');
const { default: ConversationRating } = await import('../ConversationRating');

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

const composer = () => renderWithQuery(<MessageComposer conversationId="c1" isHumanInTheLoop lastMessageDate={NOW} />);
const rating = () => renderWithQuery(<ConversationRating conversationId="c1" initialRating={null} />);
const textbox = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const star = () => screen.getByRole('button', { name: 'Calificar 3 de 5' }) as HTMLButtonElement;
const READ_ONLY = 'Solo lectura: no podés enviar mensajes en esta conversación.';

describe('MessageComposer gate', () => {
  it('enables the reply box with tool.chat-console-send:execute', async () => {
    me = meWith(['tool.chat-console-send:execute']);
    composer();
    await waitFor(() => expect(textbox().disabled).toBe(false));
    expect(screen.queryByText(READ_ONLY)).toBeNull();
  });

  it('is read-only with only the legacy chat:send key', async () => {
    me = meWith(['chat:send']);
    composer();
    await waitFor(() => expect(screen.getByText(READ_ONLY)).toBeTruthy());
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('fails closed with an empty permission set', async () => {
    me = meWith([]);
    composer();
    await waitFor(() => expect(screen.getByText(READ_ONLY)).toBeTruthy());
  });

  it('fails closed when /me cannot be read', async () => {
    me = 'network-error';
    composer();
    await waitFor(() => expect(screen.getByText(READ_ONLY)).toBeTruthy());
  });

  it('fails closed on a /me error status', async () => {
    me = { status: 500, body: { error: 'x' } };
    composer();
    await waitFor(() => expect(screen.getByText(READ_ONLY)).toBeTruthy());
  });

  it('stays disabled while /me is loading', () => {
    me = meWith(['tool.chat-console-send:execute']);
    composer();
    expect(textbox().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Enviar mensaje' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ConversationRating gate', () => {
  it('enables the stars with tool.chat-console-send:execute', async () => {
    me = meWith(['tool.chat-console-send:execute']);
    rating();
    await waitFor(() => expect(star().disabled).toBe(false));
  });

  it.each([
    ['only the legacy chat:send key', meWith(['chat:send'])],
    ['an empty permission set', meWith([])],
    ['a /me error status', { status: 500, body: { error: 'x' } } as Reply],
    ['/me unreadable', 'network-error' as const],
  ])('offers no stars with %s', async (_name, answer) => {
    me = answer;
    rating();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('Sin calificación')).toBeTruthy());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('stays disabled while /me is loading', () => {
    me = meWith(['tool.chat-console-send:execute']);
    rating();
    expect(star().disabled).toBe(true);
  });
});
