// @vitest-environment jsdom
// The open conversation on a phone: one header row, one state, runs of messages.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import type { ChatConversationBodyProps } from '../ChatConversationBody';
import type { Message } from '@/core/modules/chat/lib/chatClient';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { OPERATORS, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
let grants = [
  'tool.chat-console-read:execute',
  'tool.chat-console-send:execute',
  'tool.chat-console-take-control:execute',
  'tool.chat-console-return-control:execute',
];
const ALL = grants;
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(grants), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(390);
  setFrameWidth(390);
  grants = ALL;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/chat/operators' ? reply({ body: OPERATORS }) : reply({ status: 404, body: {} }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Instants of one afternoon, newest last.
const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 7, 13, 18, minute, second)).toISOString();
let serial = 0;
const message = (source: 'channel' | 'bot' | 'human' | 'system', text: string, sentDate: string, displayName?: string) =>
  ({
    id: `m${++serial}`,
    text,
    sentDate,
    source,
    displayName: displayName ?? null,
    isInbound: source === 'channel',
    isAgentMessage: source === 'bot',
    isHumanMessage: source === 'human',
  }) as unknown as Message;

const thread = (over: Partial<ChatConversationBodyProps> = {}) =>
  renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop
        lastMessageDate={new Date().toISOString()}
        channel="Whatsapp"
        contactTitle="María de los Ángeles Fernández"
        contactSubtitle="+54 9 34 1555-0142"
        rating={null}
        needsHumanIntervention={false}
        isClosed={false}
        {...over}
      />
    </ChatConsoleLayout>,
  );
const under = () => screen.getByTestId('thread-subtitle').textContent;
const metas = () => screen.queryAllByTestId('message-meta').map((m) => m.textContent);

describe('header', () => {
  it('has one line under the name: the state the person needs now', () => {
    thread({ needsHumanIntervention: true });
    expect(under()).toBe('Necesita persona');
    expect(screen.queryByTestId('status-strip')).toBeNull();
    expect(screen.queryByTestId('status-dot')).toBeNull();
  });

  it.each([
    ['with a person', { isHumanInTheLoop: true }, 'Con una persona'],
    ['paused', { isHumanInTheLoop: false, aiState: 'paused' as never }, 'Pausado'],
    ['closed', { isClosed: true }, 'Cerrada'],
    ['with the bot, nothing to say: the channel', { isHumanInTheLoop: false }, 'WhatsApp · +54 9 34 1555-0142'],
  ])('%s', (_name, props, line) => {
    thread(props);
    expect(under()).toBe(line);
  });

  it('keeps what the line leaves out at the top of the menu', () => {
    thread({
      segment: 'VIP',
      channelLine: { id: 'l1', label: 'Ventas' },
      escalationReason: 'Quiere cambiar el pedido',
      ratingStats: { average: 4, count: 7 } as never,
      assignedUserId: 'u2',
      assignedUserName: 'Bruno Paz',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    const info = screen.getByTestId('thread-menu-info').textContent;
    for (const words of ['WhatsApp · +54 9 34 1555-0142', 'Línea Ventas', 'VIP', 'Asignada a Bruno Paz', 'Calificación 4 de 5 (7)', 'Motivo: Quiere cambiar el pedido']) {
      expect(info).toContain(words);
    }
  });

  it('offers one take or return: in the header with control, where the box is without it', () => {
    thread({ contactTitle: 'Ana Torres' });
    expect(screen.getByRole('button', { name: 'Devolver' }).textContent).toBe('Devolver');
    cleanup();
    // A long name takes the room of the word: the button keeps its name for who listens.
    thread();
    expect(screen.getByRole('button', { name: 'Devolver' }).textContent).toBe('');
    cleanup();
    thread({ isHumanInTheLoop: false });
    expect(screen.getAllByRole('button', { name: /^Tomar/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Tomar el control' })).toBeTruthy();
  });

  it('keeps Tomar in the header for who may take but not send', () => {
    grants = ['tool.chat-console-read:execute', 'tool.chat-console-take-control:execute'];
    thread({ isHumanInTheLoop: false });
    expect(screen.getByRole('button', { name: 'Tomar' })).toBeTruthy();
  });
});

const RUNS = () => [
  message('channel', 'Hola', at(0), 'María'),
  message('channel', 'Quería consultar', at(0, 10), 'María'),
  message('bot', 'Sí, tenemos stock', at(1)),
  message('bot', '¿Te paso el precio?', at(1, 30)),
  message('human', 'Te escribe Martín', at(10), 'Martín Ruiz'),
  message('channel', 'Gracias', at(30), 'María'),
  message('channel', 'Una más', at(50), 'María'),
];

describe('messages', () => {
  it('say author and hour once per run', () => {
    thread({ initialMessages: RUNS() });
    // A new run after twenty minutes of silence, even from the same person.
    expect(metas()).toEqual(['María·15:00', 'Agente IA·15:01', 'Martín Ruiz·15:10', 'María·15:30', 'María·15:50']);
  });

  it('say the name once when it is the role', () => {
    thread({ initialMessages: [message('channel', 'Hola', at(0))] });
    expect(metas()).toEqual(['Cliente·15:00']);
  });

  it('keep every author line on the computer, without repeating the role', () => {
    setViewport(1600);
    setFrameWidth(1600);
    thread({ initialMessages: [message('channel', 'Hola', at(0)), message('channel', 'Otra', at(0, 5))] });
    expect(metas()).toEqual(['Cliente·15:00', 'Cliente·15:00']);
  });

  it('stay at the last one when the thread gets shorter', () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private run: () => void) {}
      observe() { resized.push(this.run); }
      disconnect() {}
    });
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    thread({ initialMessages: RUNS() });
    const list = screen.getByTestId('chat-thread-scroll');
    list.scrollTop = 0;
    resized.forEach((run) => run());
    expect(list.scrollTop).toBe(900);
    // Reading further up, a resize moves nothing.
    list.scrollTop = 100;
    fireEvent.scroll(list);
    resized.forEach((run) => run());
    expect(list.scrollTop).toBe(100);
    height.mockRestore();
  });

  it('send with a round icon that keeps its name', () => {
    thread();
    const send = screen.getByRole('button', { name: 'Enviar mensaje' });
    expect(send.textContent).toBe('');
    expect(send.className).toContain('rounded-full');
    expect(send.className).toContain('h-11 w-11');
  });
});
