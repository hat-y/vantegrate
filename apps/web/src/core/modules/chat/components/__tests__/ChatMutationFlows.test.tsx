// @vitest-environment jsdom

/**
 * The thread's send, take-control, rating and polling flows go through the BFF
 * routes that relay to the Rust console API (T68): the backend's RFC 9457 problem
 * arrives adapted (`message` + `code`) and its text reaches the operator. Only
 * `fetch` (the BFF) is faked.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import type { ChatMessageDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { NOW, problem, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.chat-console-send:execute', 'tool.chat-console-take-control:execute', 'tool.chat-console-transfer:execute', 'tool.chat-console-return-control:execute']),
    roleKey: 'admin',
    loading: false,
    error: null,
  }),
}));

const { default: MessageComposer } = await import('../MessageComposer');
const { default: HitlControlButton } = await import('../HitlControlButton');
const { default: ConversationRating } = await import('../ConversationRating');
const { default: ChatThread } = await import('../ChatThread');

const NOT_LIVE = 'Conversation is not live for intervention (>24h since last activity)';
const fetchMock = vi.fn();

beforeEach(() => vi.stubGlobal('fetch', fetchMock.mockReset()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('problems of the Rust API reach the operator', () => {
  it('send: a 409 CONVERSATION_NOT_LIVE shows the 24 h window copy and keeps the text', async () => {
    fetchMock.mockResolvedValue(reply(problem(409, 'CONVERSATION_NOT_LIVE', NOT_LIVE)));
    renderWithQuery(<MessageComposer conversationId="c1" isHumanInTheLoop lastMessageDate={NOW} />);
    const box = screen.getByLabelText('Mensaje') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Hola' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toContain('24');
    expect(box.value).toBe('Hola');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/chat/messages/c1');
  });

  it('take control: a 409 CONVERSATION_NOT_LIVE shows the window copy and rolls the toggle back', async () => {
    fetchMock.mockResolvedValue(reply(problem(409, 'CONVERSATION_NOT_LIVE', NOT_LIVE)));
    renderWithQuery(
      <HitlControlButton conversationId="c1" isHumanInTheLoop={false} lastMessageDate={NOW} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('24');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/chat/hitl/c1');
    expect(screen.getByRole('button', { name: 'Tomar' })).toBeTruthy();
  });

  it('rating: a fixed sentence is shown and the stars roll back', async () => {
    fetchMock.mockResolvedValue(reply(problem(409, 'CONVERSATION_CLOSED', 'Conversation is closed')));
    renderWithQuery(<ConversationRating conversationId="c1" initialRating={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Calificar 4 de 5' }));
    expect(await screen.findByText('No se pudo guardar la calificación.')).toBeTruthy();
    expect(screen.queryByText('Conversation is closed')).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/chat/rating/c1');
  });
});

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

describe('the thread polls the console messages GET', () => {
  it('asks for what follows the last message, appends the new ones once, never calls the legacy poll', async () => {
    const first = message('m1', 'primero', '2026-01-01T10:00:00.000000Z');
    const second = message('m2', 'segundo', '2026-01-01T10:00:05.000000Z');
    fetchMock.mockImplementation(async () => reply({ body: { messages: [first, second], latestCursor: 'v1.x' } }));
    renderWithQuery(<ChatThread conversationId="c1" initialMessages={[first]} />);
    expect(await screen.findByText('segundo')).toBeTruthy();
    expect(screen.getAllByText('primero')).toHaveLength(1);
    const url = new URL(fetchMock.mock.calls[0][0] as string, 'http://localhost');
    expect(url.pathname).toBe('/api/chat/conversations/c1/messages');
    expect(url.searchParams.get('since')).toBe('2026-01-01T10:00:00.000000Z');
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/poll'))).toBe(false);
  });
});
