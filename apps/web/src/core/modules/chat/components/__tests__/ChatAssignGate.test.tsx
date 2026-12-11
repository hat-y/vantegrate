// @vitest-environment jsdom

/**
 * "Asignar" (the ⋮ menu entry and its panel) needs `tool.chat-console-transfer:execute` of
 * `/api/auth/me`, fail-closed: send alone is not enough, and nothing shows while /me loads or
 * fails. The real permissions hook runs; only `fetch` is faked.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, OPERATORS, reply, type Reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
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

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
const assignItem = () => screen.queryByRole('menuitem', { name: 'Asignar' });

describe('Asignar gate', () => {
  it('shows Asignar with tool.chat-console-transfer:execute', async () => {
    me = meWith(['tool.chat-console-transfer:execute']);
    thread();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', expect.anything()));
    await waitFor(() => {
      openMenu();
      expect(assignItem()).not.toBeNull();
    });
  });

  it('hides Asignar with send alone (and still lists the other menu items)', async () => {
    me = meWith(['tool.chat-console-send:execute', 'tool.chat-console-read:execute']);
    thread();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Resumen' })).toBeTruthy();
    expect(assignItem()).toBeNull();
  });

  it('hides Asignar with no permissions at all', async () => {
    me = meWith([]);
    thread();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    openMenu();
    expect(assignItem()).toBeNull();
  });

  it('hides Asignar while /me is loading', () => {
    me = meWith(['tool.chat-console-transfer:execute']);
    thread();
    openMenu();
    expect(assignItem()).toBeNull();
  });

  it('fails closed when /me cannot be read', async () => {
    me = 'network-error';
    thread();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    openMenu();
    expect(assignItem()).toBeNull();
  });
});
