// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, OPERATORS, conversationDto, problem, reply, type Reply } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(['tool.chat-console-read:execute', 'tool.chat-console-take-control:execute', 'tool.chat-console-transfer:execute', 'tool.chat-console-return-control:execute']), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const ANA = OPERATORS.operators[0];
const BRUNO = OPERATORS.operators[1];
const fetchMock = vi.fn();
let assignReply: Reply;
let hitlReply: Reply;
let operatorsReply: Reply;
let readReply: Reply;

function backend(url: string) {
  if (url === '/api/chat/operators') return reply(operatorsReply);
  if (url === '/api/chat/conversations/c1/assign') return reply(assignReply);
  if (url === '/api/chat/hitl/c1') return reply(hitlReply);
  if (url === '/api/chat/conversations/c1/read') return reply(readReply);
  return reply({ status: 404, body: {} });
}
const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  refresh.mockReset();
  operatorsReply = { body: OPERATORS };
  readReply = { body: { id: 'c1', isUnread: false } };
  assignReply = { body: conversationDto('c1', { assignedUserId: ANA.id, assignedUserName: ANA.name }) };
  hitlReply = { body: conversationDto('c1', { isHumanInTheLoop: true, assignedUserId: BRUNO.id, assignedUserName: BRUNO.name }) };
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
  fireEvent.click(screen.getByTestId('assignee-button'));
  return screen.findByRole('dialog', { name: 'Asignar conversación' });
}

describe('Asignar', () => {
  it('lists the chat operators, calls the assign route and the header shows the assignee', async () => {
    thread();
    expect(screen.getByTestId('assignee-button').textContent).toBe('Asignar');
    const panel = await openAssign();
    expect(await within(panel).findByRole('button', { name: 'Ana Molina' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Asignarme' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Bruno Paz' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Sin asignar' })).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Ana Molina' }));
    await waitFor(() => expect(screen.getByTestId('assignee-button').textContent).toBe('AMAna Molina'));
    const [, init] = calls('/api/chat/conversations/c1/assign')[0];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ userId: ANA.id });
    expect(screen.queryByRole('dialog', { name: 'Asignar conversación' })).toBeNull();
  });

  it('"Asignarme" assigns the caller (currentUserId) and is not offered when already theirs', async () => {
    assignReply = { body: conversationDto('c1', { assignedUserId: BRUNO.id, assignedUserName: BRUNO.name }) };
    thread();
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Asignarme' }));
    await waitFor(() => expect(screen.getByTestId('assignee-button').textContent).toBe('BPBruno Paz'));
    expect(JSON.parse(calls('/api/chat/conversations/c1/assign')[0][1].body)).toEqual({ userId: BRUNO.id });

    const again = await openAssign();
    await within(again).findByRole('button', { name: 'Sin asignar' });
    expect(within(again).queryByRole('button', { name: 'Asignarme' })).toBeNull();
  });

  it('shows the photo of each operator, and of the one assigned', async () => {
    const photoUrl = `/api/v1/users/${ANA.id}/photo?v=1`;
    operatorsReply = { body: { ...OPERATORS, operators: [{ ...ANA, photoUrl }, BRUNO] } };
    thread();
    const panel = await openAssign();
    const ana = await within(panel).findByRole('button', { name: 'Ana Molina' });
    await waitFor(() => expect(ana.querySelector('img')?.getAttribute('src')).toBe(`/api/users/${ANA.id}/photo?v=1`));
    fireEvent.click(ana);
    await waitFor(() => expect(screen.getByTestId('assignee-button').querySelector('img')).toBeTruthy());
  });

  it('asks the chat operators route, never the core users route', async () => {
    thread();
    const panel = await openAssign();
    await within(panel).findByRole('button', { name: 'Ana Molina' });
    expect(calls('/api/chat/operators')).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/core/v1/users'))).toBe(false);
    expect(panel.textContent).not.toContain('ana@acme.test');
    expect(panel.textContent).not.toContain('bruno@acme.test');
  });

  it('does not crash or show the payload when the operators body has no list', async () => {
    operatorsReply = { body: { currentUserId: BRUNO.id, note: 'ana@acme.test SELECT email' } };
    thread();
    const panel = await openAssign();
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'No se pudo cargar la lista de operadores.',
    );
    expect(panel.textContent).not.toContain('ana@acme.test');
    expect(panel.textContent).not.toContain('SELECT');
  });

  it.each([
    [403, 'FORBIDDEN', 'forbidden', 'No tenés permiso para ver la lista de operadores.'],
    [403, 'MODULE_NOT_LICENSED', 'module not licensed', 'El módulo de chat no está habilitado para tu organización.'],
    [500, 'INTERNAL', 'SELECT email FROM users WHERE id = ana@acme.test', 'No se pudo cargar la lista de operadores.'],
  ])('says in Spanish why the operators cannot load (%i %s)', async (status, code, detail, spanish) => {
    operatorsReply = problem(status, code, detail);
    thread();
    const panel = await openAssign();
    expect((await within(panel).findByRole('alert')).textContent).toBe(spanish);
    expect(within(panel).queryByRole('button', { name: 'Asignarme' })).toBeNull();
    expect(screen.queryByText(detail)).toBeNull();
  });

  it('shows the assignee in the Detalles tab too', async () => {
    thread();
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Ana Molina' }));
    await waitFor(() => expect(screen.getByTestId('assignee-button').textContent).toBe('AMAna Molina'));
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Detalles' }));
    expect(screen.getByTestId('chat-details-drawer').textContent).toContain('Asignada aAna Molina');
  });

  it('"Sin asignar" clears the assignment with userId null', async () => {
    assignReply = { body: conversationDto('c1') };
    thread({ assignedUserId: ANA.id, assignedUserName: ANA.name });
    expect(screen.getByTestId('assignee-button').textContent).toBe('AMAna Molina');
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Sin asignar' }));
    await waitFor(() => expect(screen.getByTestId('assignee-button').textContent).toBe('Asignar'));
    expect(JSON.parse(calls('/api/chat/conversations/c1/assign')[0][1].body)).toEqual({ userId: null });
  });

  it('keeps the header and says why when the backend refuses (409 USER_INACTIVE)', async () => {
    assignReply = problem(409, 'USER_INACTIVE', 'user is inactive');
    thread();
    const panel = await openAssign();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Asignarme' }));
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'Ese usuario está desactivado y no puede recibir conversaciones.',
    );
    expect(screen.getByTestId('assignee-button').textContent).toBe('Asignar');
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
    await waitFor(() => expect(screen.getByTestId('assignee-button').textContent).toBe('BPBruno Paz'));
    expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy();
  });

  it('keeps working when the answer carries no conversation', async () => {
    hitlReply = { body: {} };
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy());
    expect(screen.getByTestId('assignee-button').textContent).toBe('Asignar');
  });
});

describe('read marker', () => {
  it('opening an unread conversation posts the read marker up to its last message', async () => {
    thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    expect(JSON.parse(calls('/api/chat/conversations/c1/read')[0][1].body)).toEqual({ upTo: NOW });
  });

  it('posts once per (conversation, last message): a re-render with the same data does not repost', async () => {
    const view = thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    view.rerender(
      <ChatConsoleLayout userKey="u1" sidebar={<div />}>
        <ChatConversationBody
          conversationId="c1" initialMessages={[]} isHumanInTheLoop={false} lastMessageDate={NOW}
          channel="Whatsapp" contactTitle="Carolina Benítez" contactSubtitle={null} rating={null}
          needsHumanIntervention={false} isClosed={false} isUnread
        />
      </ChatConsoleLayout>,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1);
  });

  it('does not retry a failed marker post, and the thread keeps working', async () => {
    readReply = problem(503, 'UPSTREAM_ERROR', 'boom');
    thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 60));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Tomar' })).toBeTruthy();
  });

  it('posts again for a newer last message', async () => {
    const view = thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    const later = new Date(Date.now() + 60_000).toISOString();
    view.rerender(
      <ChatConsoleLayout userKey="u1" sidebar={<div />}>
        <ChatConversationBody
          conversationId="c1" initialMessages={[]} isHumanInTheLoop={false} lastMessageDate={later}
          channel="Whatsapp" contactTitle="Carolina Benítez" contactSubtitle={null} rating={null}
          needsHumanIntervention={false} isClosed={false} isUnread
        />
      </ChatConsoleLayout>,
    );
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(2));
    expect(JSON.parse(calls('/api/chat/conversations/c1/read')[1][1].body)).toEqual({ upTo: later });
  });

  const body = (over: Partial<React.ComponentProps<typeof ChatConversationBody>>) => (
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1" initialMessages={[]} isHumanInTheLoop={false} lastMessageDate={NOW}
        channel="Whatsapp" contactTitle="Carolina Benítez" contactSubtitle={null} rating={null}
        needsHumanIntervention={false} isClosed={false} {...over}
      />
    </ChatConsoleLayout>
  );

  it('dedupes per (conversation, last message) when the effect re-runs (unread flips off and on, same last message)', async () => {
    const view = thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    view.rerender(body({ isUnread: false, contactTitle: 'Otro' }));
    view.rerender(body({ isUnread: true, contactTitle: 'Otro 2' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1);
  });

  it('does not retry a failed post when the effect re-runs for the same last message', async () => {
    readReply = problem(503, 'UPSTREAM_ERROR', 'boom');
    const view = thread({ isUnread: true });
    await waitFor(() => expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    view.rerender(body({ isUnread: false }));
    view.rerender(body({ isUnread: true }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(1);
  });

  it('does not touch the marker of a conversation that is already read', async () => {
    thread({ isUnread: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls('/api/chat/conversations/c1/read')).toHaveLength(0);
  });
});
