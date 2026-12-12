// @vitest-environment jsdom

/**
 * The thread opens on the NEWEST page (D65): "Cargar mensajes anteriores" loads the
 * older page with `order=desc&cursor=<nextCursor>` and prepends it; polling resumes
 * forward with an inclusive `since` and never duplicates the last message. Only
 * `fetch` (the BFF) is faked, with typeshare-shaped payloads.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ChatMessageDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));

const { default: ChatThread } = await import('../ChatThread');

const fetchMock = vi.fn();
const message = (id: string, text: string, sentDate: string): ChatMessageDto => ({
  id,
  conversationId: 'c1',
  text,
  isInbound: true,
  isAgentMessage: false,
  isHumanMessage: false,
  sentDate,
  source: 'channel',
});
const m1 = message('m1', 'uno', '2026-01-01T10:00:00.000000Z');
const m2 = message('m2', 'dos', '2026-01-01T10:00:01.000000Z');
const m3 = message('m3', 'tres', '2026-01-01T10:00:02.000000Z');
const m4 = message('m4', 'cuatro', '2026-01-01T10:00:03.000000Z');

const urlOf = (call: unknown[]) => new URL(call[0] as string, 'http://localhost');
const OLDER = 'Cargar mensajes anteriores';

beforeEach(() => vi.stubGlobal('fetch', fetchMock.mockReset()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('older messages of the thread', () => {
  it('requests order=desc&cursor=<nextCursor> and prepends the older page without duplicates', async () => {
    fetchMock.mockImplementation(async (u: string) => {
      const url = new URL(u, 'http://localhost');
      if (url.searchParams.get('order') === 'desc') {
        // an overlapping row (m3) must not be shown twice
        return reply({ body: { messages: [m1, m2, m3], nextCursor: null } });
      }
      return reply({ body: { messages: [] } });
    });
    renderWithQuery(<ChatThread conversationId="c1" initialMessages={[m3, m4]} initialNextCursor="v1.cursor-m3" />);
    fireEvent.click(await screen.findByRole('button', { name: OLDER }));
    expect(await screen.findByText('uno')).toBeTruthy();
    const call = fetchMock.mock.calls.map(urlOf).find((u) => u.searchParams.get('order') === 'desc')!;
    expect(call.pathname).toBe('/api/chat/conversations/c1/messages');
    expect(call.searchParams.get('cursor')).toBe('v1.cursor-m3');
    expect(call.searchParams.has('since')).toBe(false);
    const texts = screen.getAllByText(/^(uno|dos|tres|cuatro)$/).map((e) => e.textContent);
    expect(texts).toEqual(['uno', 'dos', 'tres', 'cuatro']);
    // that was the last older page
    expect(screen.queryByRole('button', { name: OLDER })).toBeNull();
  });

  it('keeps the scroll position when prepending', async () => {
    const heights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.children.length * 100;
    });
    try {
      fetchMock.mockImplementation(async (u: string) =>
        reply({ body: new URL(u, 'http://localhost').searchParams.get('order') === 'desc' ? { messages: [m1, m2], nextCursor: null } : { messages: [] } }),
      );
      const { container } = renderWithQuery(
        <ChatThread conversationId="c1" initialMessages={[m3, m4]} initialNextCursor="v1.c" />,
      );
      const box = container.querySelector('div.overflow-y-auto') as HTMLElement;
      box.scrollTop = 0;
      fireEvent.click(await screen.findByRole('button', { name: OLDER }));
      await screen.findByText('uno');
      await waitFor(() => expect(box.scrollTop).toBe(100)); // 100px per child: +2 messages, -1 control (last older page)
    } finally {
      heights.mockRestore();
    }
  });

  it('shows no control when there is no nextCursor', async () => {
    fetchMock.mockImplementation(async () => reply({ body: { messages: [] } }));
    renderWithQuery(<ChatThread conversationId="c1" initialMessages={[m3]} initialNextCursor={null} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: OLDER })).toBeNull();
  });

  it('a poll with an inclusive since does not duplicate the last message', async () => {
    fetchMock.mockImplementation(async () => reply({ body: { messages: [m3, m4], latestCursor: 'v1.x' } }));
    renderWithQuery(<ChatThread conversationId="c1" initialMessages={[m3]} initialNextCursor="v1.c" />);
    expect(await screen.findByText('cuatro')).toBeTruthy();
    expect(screen.getAllByText('tres')).toHaveLength(1);
    const url = urlOf(fetchMock.mock.calls[0]);
    expect(url.searchParams.get('since')).toBe(m3.sentDate);
    expect(url.searchParams.has('order')).toBe(false);
  });
});
