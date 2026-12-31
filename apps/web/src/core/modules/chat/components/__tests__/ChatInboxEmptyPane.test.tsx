// @vitest-environment jsdom
// Sellium (counted on the server) and Arconte (not counted) show the same empty pane.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { makeQueryClient } from '@/core/lib/query/makeQueryClient';
import { chatKeys } from '@/core/modules/chat/lib/chatConsoleQueries';
import ChatInboxEmptyPane from '../../pages/ChatInboxEmptyPane';

afterEach(cleanup);

function paneText(conversations: unknown[] | null, conversationCount?: number): string {
  const client = makeQueryClient();
  if (conversations) {
    client.setQueryData(chatKeys.conversations('all', ''), {
      pages: [{ conversations, nextCursor: null }],
      pageParams: [undefined],
    });
  }
  const view = render(
    <QueryClientProvider client={client}>
      <ChatInboxEmptyPane conversationCount={conversationCount} />
    </QueryClientProvider>,
  );
  const text = view.container.textContent ?? '';
  view.unmount();
  return text;
}

describe('console empty pane', () => {
  it('says the same with and without a server count', () => {
    expect(paneText([{ id: 'c1' }])).toBe(paneText(null, 6));
    expect(paneText([{ id: 'c1' }])).toContain('Elegí una conversación');
    expect(paneText([])).toBe(paneText(null, 0));
    expect(paneText([])).toContain('Aún no hay conversaciones activas');
  });

  it('does not claim there are none while the list is unknown', () => {
    paneText(null);
    expect(screen.queryByText(/Aún no hay/)).toBeNull();
    expect(paneText(null)).toContain('Elegí una conversación');
  });

  it('leaves the list that the console loads refreshable', async () => {
    const client = makeQueryClient();
    const queryKey = chatKeys.conversations('all', '');
    const load = vi.fn(async () => ({ conversations: [{ id: 'c1' }], nextCursor: null }));
    function List() {
      useInfiniteQuery({ queryKey, queryFn: load, initialPageParam: undefined, getNextPageParam: () => undefined });
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <List />
        <ChatInboxEmptyPane />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await client.invalidateQueries({ queryKey });
    expect(load).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(queryKey)?.status).toBe('success');
  });

  it('reads the list without a request or a console error of its own, and follows it (S14)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = makeQueryClient();
    render(
      <QueryClientProvider client={client}>
        <ChatInboxEmptyPane />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Elegí una conversación')).toBeTruthy();
    // The console's list arrives later, and empties or fills.
    const answer = (conversations: unknown[]) =>
      act(async () => {
        client.setQueryData(chatKeys.conversations('all', ''), {
          pages: [{ conversations, nextCursor: null }],
          pageParams: [undefined],
        });
      });
    await answer([]);
    await waitFor(() => expect(screen.getByText('Aún no hay conversaciones activas')).toBeTruthy());
    await answer([{ id: 'c1' }]);
    await waitFor(() => expect(screen.getByText('Elegí una conversación')).toBeTruthy());
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });
});
