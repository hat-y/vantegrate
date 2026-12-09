// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, USERS, conversationDto, problem, reply, type Reply } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const ANA = USERS[0];
const fetchMock = vi.fn();
let assignReply: Reply;
let hitlReply: Reply;

function backend(url: string) {
  if (url === '/api/core/v1/users') return reply({ body: { users: USERS } });
  if (url === '/api/chat/conversations/c1/assign') return reply(assignReply);
  if (url === '/api/chat/hitl/c1') return reply(hitlReply);
  if (url === '/api/chat/conversations/c1/read') return reply({ body: { id: 'c1', isUnread: false } });
  return reply({ status: 404, body: {} });
}
const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  refresh.mockReset();
  assignReply = { body: conversationDto('c1', { assignedUserId: ANA.id, assignedUserName: ANA.displayName }) };
  hitlReply = { body: conversationDto('c1', { isHumanInTheLoop: true, assignedUserId: USERS[1].id, assignedUserName: USERS[1].displayName }) };
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function thread(over: Partial<React.ComponentProps<typeof ChatConversationBody>> = {}) {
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
        {...over}
      />
    </ChatConsoleLayout>,
  );
}

async function openAssign() {
  fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Asignar' }));
  return screen.findByRole('dialog', { name: 'Asignar conversación' });
}

describe('Asignar', () => {
  it('lists the active users, calls the assign route and the header shows the assignee', async () => {
    thread();
    expect(screen.queryByTestId('assignee-tag')).toBeNull();
    const panel = await openAssign();
    expect(await within(panel).findByRole('button', { name: 'Ana Molina' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Bruno Paz' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Carla Baja' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Sin asignar' })).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Ana Molina' }));
    await waitFor(() => expect(screen.getByTestId('assignee-tag').textContent).toBe('Asignada a Ana Molina'));
    const [, init] = calls('/api/chat/conversations/c1/assign')[0];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ userId: ANA.id });
    expect(screen.queryByRole('dialog', { name: 'Asignar conversación' })).toBeNull();
  });

  it('shows the assignee in the Detalles tab too', async () => {
    thread();
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Ana Molina' }));
    await waitFor(() => screen.getByTestId('assignee-tag'));
    fireEvent.click(screen.getByRole('button', { name: 'Detalles del contacto' }));
    expect(screen.getByTestId('chat-details-drawer').textContent).toContain('Asignada aAna Molina');
  });

  it('"Sin asignar" clears the assignment with userId null', async () => {
    assignReply = { body: conversationDto('c1') };
    thread({ assignedUserId: ANA.id, assignedUserName: ANA.displayName });
    expect(screen.getByTestId('assignee-tag').textContent).toBe('Asignada a Ana Molina');
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Sin asignar' }));
    await waitFor(() => expect(screen.queryByTestId('assignee-tag')).toBeNull());
    expect(JSON.parse(calls('/api/chat/conversations/c1/assign')[0][1].body)).toEqual({ userId: null });
  });

  it('keeps the header and says why when the backend refuses (409 USER_INACTIVE)', async () => {
    assignReply = problem(409, 'USER_INACTIVE', 'user is inactive');
    thread();
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Bruno Paz' }));
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'Ese usuario está desactivado y no puede recibir conversaciones.',
    );
    expect(screen.queryByTestId('assignee-tag')).toBeNull();
  });

  it('closes with Escape without calling the assign route', async () => {
    thread();
    const panel = await openAssign();
    await within(panel).findByRole('button', { name: 'Ana Molina' });
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Asignar conversación' })).toBeNull();
    expect(calls('/api/chat/conversations/c1/assign')).toHaveLength(0);
  });
});

describe('take control reflects the response (S37)', () => {
  it('shows who the backend assigned after Tomar', async () => {
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    await waitFor(() => expect(screen.getByTestId('assignee-tag').textContent).toBe('Asignada a Bruno Paz'));
    expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy();
  });

  it('keeps working when the answer carries no conversation', async () => {
    hitlReply = { body: {} };
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy());
    expect(screen.queryByTestId('assignee-tag')).toBeNull();
  });
});

describe('read marker', () => {
  it('opening an unread conversation posts the read marker up to its last message', async () => {
    thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    expect(JSON.parse(calls('/api/chat/conversations/c1/read')[0][1].body)).toEqual({ upTo: NOW });
  });

  it('does not touch the marker of a conversation that is already read', async () => {
    thread({ isUnread: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(0);
  });
});
