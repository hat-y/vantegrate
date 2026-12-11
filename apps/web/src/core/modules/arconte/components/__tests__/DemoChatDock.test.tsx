// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { render } from '@testing-library/react';
import DemoChatDock from '../DemoChatDock';

vi.mock('next/navigation', () => ({
  usePathname: () => '/arconte/estadisticas',
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('chat dock', () => {
  it('sends the question to the agent and shows the reply', async () => {
    let polls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (path.startsWith('/api/chat/send')) {
        return new Response(
          JSON.stringify({
            conversationId: 'c1',
            messageId: 'm1',
            status: 'queued',
            humanInTheLoop: false,
          }),
          { status: 202, headers: { 'Content-Type': 'application/json' } },
        );
      }
      polls += 1;
      const messages =
        polls < 2
          ? []
          : [
              {
                id: 'm2',
                sessionId: 's',
                channel: 'Web',
                direction: 'outbound',
                author: 'bot',
                content: 'El asado más caro es Austral.',
                createdAt: '2026-12-11T16:00:00Z',
              },
            ];
      return new Response(JSON.stringify({ messages, latestCursor: polls < 2 ? null : 'c1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<DemoChatDock />);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Escribir mensaje' }), {
      target: { value: '¿Quién está más caro en el asado?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getByText('El asado más caro es Austral.')).toBeTruthy());
    const sendCall = fetchMock.mock.calls.find((call) => String(call[0]).startsWith('/api/chat/send'));
    expect(sendCall).toBeTruthy();
    const body = JSON.parse(String((sendCall?.[1] as RequestInit).body));
    expect(body.channel).toBe('Web');
    expect(body.chatInput).toBe('¿Quién está más caro en el asado?');
  });
});
