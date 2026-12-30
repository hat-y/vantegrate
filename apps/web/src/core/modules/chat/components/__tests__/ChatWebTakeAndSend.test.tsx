// @vitest-environment jsdom

/**
 * Web chat flow of the e2e (chat-console.spec.ts): the composer is locked, the
 * operator takes control, the composer opens and the reply goes to the BFF.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, OPERATORS, conversationDto, reply } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set([
      'tool.chat-console-read:execute',
      'tool.chat-console-send:execute',
      'tool.chat-console-take-control:execute',
      'tool.chat-console-return-control:execute',
    ]),
    roleKey: 'operator',
    loading: false,
    error: null,
  }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const BRUNO = OPERATORS.operators[1];
const fetchMock = vi.fn();
let releaseHitl: () => void = () => {};
let hitlGate: Promise<void> = Promise.resolve();
const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  refresh.mockReset();
  hitlGate = new Promise<void>((resolve) => {
    releaseHitl = resolve;
  });
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/chat/operators') return reply({ body: OPERATORS });
    if (url === '/api/chat/hitl/c1') {
      await hitlGate;
      return reply({
        body: conversationDto('c1', {
          channel: 'Web',
          isHumanInTheLoop: true,
          aiState: 'human' as never,
          assignedUserId: BRUNO.id,
          assignedUserName: BRUNO.name,
        }),
      });
    }
    if (url === '/api/chat/messages/c1') return reply({ status: 201, body: { id: 'm1' } });
    return reply({ status: 404, body: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('web chat: Tomar -> composer -> Enviar mensaje', () => {
  it('opens the composer after taking control and sends the reply through the BFF', async () => {
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<div />}>
        <ChatConversationBody
          conversationId="c1"
          initialMessages={[]}
          isHumanInTheLoop={false}
          lastMessageDate={NOW}
          channel="Web"
          contactTitle="Visitante web"
          contactSubtitle={null}
          rating={null}
          needsHumanIntervention={false}
          isClosed={false}
          replyWindow={null}
          aiState={'bot'}
        />
      </ChatConsoleLayout>,
    );
    // Without control there is no box to type in.
    expect(screen.queryByLabelText('Mensaje', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    // Optimistic: Devolver shows at once, but the backend has not answered, so a
    // reply now would be refused (409 HUMAN_CONTROL_REQUIRED): the composer waits.
    await screen.findByRole('button', { name: 'Devolver' });
    const composer = screen.getByLabelText('Mensaje', { exact: true }) as HTMLTextAreaElement;
    expect(composer.disabled).toBe(true);
    expect(composer.placeholder).toBe('Cambiando el control…');
    expect(calls('/api/chat/messages/c1')).toHaveLength(0);
    releaseHitl();
    await waitFor(() => expect(composer.disabled).toBe(false));
    fireEvent.change(composer, { target: { value: 'Respuesta del operador' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await waitFor(() => expect(calls('/api/chat/messages/c1')).toHaveLength(1));
    expect(JSON.parse(calls('/api/chat/messages/c1')[0][1].body)).toEqual({ text: 'Respuesta del operador' });
  });
});
