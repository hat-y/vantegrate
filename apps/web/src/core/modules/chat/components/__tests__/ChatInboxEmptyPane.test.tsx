// @vitest-environment jsdom
// Sellium (counted on the server) and Arconte (not counted) show the same empty pane.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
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
});
