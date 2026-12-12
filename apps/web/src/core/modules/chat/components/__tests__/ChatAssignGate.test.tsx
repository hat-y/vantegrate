// @vitest-environment jsdom

/**
 * "Asignar" (the assignee button in the thread header) needs
 * `tool.chat-console-transfer:execute` from `/api/auth/me`, fail-closed: send alone is
 * not enough, and the button stays hidden while /me loads or fails. The real
 * permissions hook runs; only `fetch` is faked.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, OPERATORS, reply, type Reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const fetchMock = vi.fn();
let me: Reply | 'network-error';
const meWith = (permissions: string[]): Reply => ({ body: { user: { email: 'a@b.test', role_key: 'admin', permissions } } });

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/auth/me') {
      if (me === 'network-error') throw new TypeError('Failed to fetch');
      return reply(me);
    }
    if (url === '/api/chat/operators') return reply({ body: OPERATORS });
    return reply({ status: 404, body: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function thread() {
  return renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop={false}
        lastMessageDate={NOW}
        channel="Whatsapp"
        contactTitle="Carolina Benítez"
        contactSubtitle={null}
        rating={null}
        needsHumanIntervention={false}
        isClosed={false}
      />
    </ChatConsoleLayout>,
  );
}

const assignButton = () => screen.queryByRole('button', { name: 'Asignar' });

/** Wait until the /me request has settled and React has committed its result. */
async function settleMe(): Promise<void> {
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', expect.anything()));
  await act(async () => {
    await Promise.all(fetchMock.mock.results.map((result) => Promise.resolve(result.value).catch(() => undefined)));
  });
}

describe('Asignar gate', () => {
  it('shows Asignar with tool.chat-console-transfer:execute', async () => {
    me = meWith(['tool.chat-console-transfer:execute']);
    thread();
    expect(await screen.findByRole('button', { name: 'Asignar' })).toBeTruthy();
  });

  it('hides Asignar with send alone (and still lists the other menu items)', async () => {
    me = meWith(['tool.chat-console-send:execute', 'tool.chat-console-read:execute']);
    thread();
    await settleMe();
    expect(assignButton()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    expect(screen.getByRole('menuitem', { name: 'Resumen' })).toBeTruthy();
  });

  it('hides Asignar with no permissions at all', async () => {
    me = meWith([]);
    thread();
    await settleMe();
    expect(assignButton()).toBeNull();
  });

  it('hides Asignar while /me is loading', () => {
    me = meWith(['tool.chat-console-transfer:execute']);
    thread();
    expect(assignButton()).toBeNull();
  });

  it('fails closed when /me cannot be read', async () => {
    me = 'network-error';
    thread();
    await settleMe();
    expect(assignButton()).toBeNull();
  });
});
