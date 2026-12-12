// @vitest-environment jsdom

/**
 * T68 visual fidelity (S37/S38): full-bleed console, artboard-04 message
 * bubbles, and the "Cerradas" view. Black-box: roles, text and layout
 * attributes, no snapshots.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatMessageDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { COUNTS, conversationDto, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleInbox } = await import('../ChatConsoleInbox');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatThread } = await import('../ChatThread');
const { availableViews } = await import('../chatConsoleModel');

const fetchMock = vi.fn();

function msg(over: Partial<ChatMessageDto>): ChatMessageDto {
  return {
    id: 'm',
    conversationId: 'c1',
    text: 'hola',
    isInbound: true,
    isAgentMessage: false,
    isHumanMessage: false,
    displayName: 'Agustina Ferreyra',
    sentDate: '2026-05-04T13:02:00Z',
    source: 'channel',
    ...over,
  };
}

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    const u = new URL(url, 'http://localhost');
    if (u.pathname === '/api/chat/conversations') {
      return reply({ body: { conversations: [conversationDto('c1', { isClosed: true })] } });
    }
    if (u.pathname === '/api/chat/views/counts') return reply({ body: COUNTS });
    if (u.pathname === '/api/chat/folders') return reply({ body: { folders: [], unfiledCount: 0 } });
    if (u.pathname.endsWith('/messages')) return reply({ body: { messages: [], nextCursor: null } });
    return reply({ status: 404, body: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('full-width, full-height console', () => {
  it('renders the frame full-bleed: viewport wide, no centered max-width container', () => {
    const { container } = render(
      <ChatConsoleLayout userKey="u1" sidebar={<div>lista</div>}>
        <div>hilo</div>
      </ChatConsoleLayout>,
    );
    const frame = screen.getByTestId('chat-console-frame');
    expect(frame.getAttribute('data-layout')).toBe('full-bleed');
    expect(frame.classList.contains('w-screen')).toBe(true);
    // Neither the frame nor anything it renders inside caps or centers the width.
    for (const el of [frame, ...Array.from(container.querySelectorAll('*'))]) {
      expect(el.className.toString()).not.toMatch(/(^|\s)(max-w-(?!\[)\S+|mx-auto)(\s|$)/);
    }
    // Height is fitted to the viewport below the chrome (jsdom: top 0).
    expect(frame.style.height).toBe(`${Math.max(400, window.innerHeight)}px`);
  });
});

describe('thread messages (artboard 04)', () => {
  const thread = (messages: ChatMessageDto[]) =>
    renderWithQuery(<ChatThread conversationId="c1" initialMessages={messages} />);

  it('client: left, "Name · Cliente · HH:mm" meta above a bubble', () => {
    thread([msg({ id: '1', text: 'Hola, buen día' })]);
    const item = screen.getByText('Hola, buen día').closest('[data-message-role]')!;
    expect(item.getAttribute('data-message-role')).toBe('client');
    expect(item.getAttribute('data-side')).toBe('start');
    const meta = within(item as HTMLElement).getByTestId('message-meta');
    expect(meta.textContent).toMatch(/^Agustina Ferreyra\s*·\s*Cliente\s*·\s*\d{2}:\d{2}$/);
    expect(item.querySelector('.bg-surface')).not.toBeNull();
  });

  it('bot: right, light primary bubble, robot icon, "Agente IA · HH:mm"', () => {
    thread([msg({ id: '2', text: 'Revisé tu pedido', isInbound: false, isAgentMessage: true, source: 'bot' })]);
    const item = screen.getByText('Revisé tu pedido').closest('[data-message-role]')!;
    expect(item.getAttribute('data-message-role')).toBe('bot');
    expect(item.getAttribute('data-side')).toBe('end');
    const meta = within(item as HTMLElement).getByTestId('message-meta');
    expect(meta.textContent).toMatch(/^Agente IA\s*·\s*\d{2}:\d{2}$/);
    expect(meta.querySelector('svg')).not.toBeNull();
    expect(item.querySelector('.bg-primary-soft')).not.toBeNull();
  });

  it('human: right, navy bubble with white text, "Name · Humano · HH:mm"', () => {
    thread([
      msg({ id: '3', text: 'Soy Matías', isInbound: false, isHumanMessage: true, source: 'human', displayName: 'Matías Rojas' }),
    ]);
    const item = screen.getByText('Soy Matías').closest('[data-message-role]')!;
    expect(item.getAttribute('data-message-role')).toBe('human');
    expect(item.getAttribute('data-side')).toBe('end');
    expect(within(item as HTMLElement).getByTestId('message-meta').textContent).toMatch(
      /^Matías Rojas\s*·\s*Humano\s*·\s*\d{2}:\d{2}$/,
    );
    const bubble = item.querySelector('.bg-text-main')!;
    expect(bubble.className).toContain('text-surface');
  });

  it('system line: centered between rules, no role label, and the day chip is kept', () => {
    thread([
      msg({ id: '4', text: 'Lucía Paz asignó la conversación a Matías Rojas', source: 'system', isInbound: false }),
    ]);
    const item = screen.getByText('Lucía Paz asignó la conversación a Matías Rojas').closest('[data-message-role]')!;
    expect(item.getAttribute('data-message-role')).toBe('system');
    expect(item.className).toContain('self-center');
    expect(item.className).toContain('before:h-px');
    expect(screen.queryByTestId('message-meta')).toBeNull();
    expect(screen.queryByText(/Cliente|Humano|Agente IA/)).toBeNull();
    expect(screen.getByRole('separator')).toBeTruthy();
  });

  it('shows no uppercase role label inside the bubble', () => {
    thread([msg({ id: '5', text: 'Hola' })]);
    expect(document.querySelector('.uppercase')).toBeNull();
  });
});

describe('Cerradas view', () => {
  it('asks the API for is_closed=true and shows no count (the counts API has none)', async () => {
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox />}>
        <div />
      </ChatConsoleLayout>,
    );
    const button = await screen.findByRole('button', { name: 'Cerradas' });
    fireEvent.click(button);
    await waitFor(() => {
      const last = fetchMock.mock.calls
        .map(([u]) => new URL(u as string, 'http://localhost'))
        .filter((u) => u.pathname === '/api/chat/conversations')
        .at(-1)!;
      expect(last.searchParams.get('is_closed')).toBe('true');
    });
    expect(screen.getByRole('button', { name: 'Cerradas' }).getAttribute('aria-current')).toBe('true');
  });

  it('offers Equipo and asks the API for assigned=true over open conversations, with its count', async () => {
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox />}>
        <div />
      </ChatConsoleLayout>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Equipo, 6' }));
    await waitFor(() => {
      const last = fetchMock.mock.calls
        .map(([u]) => new URL(u as string, 'http://localhost'))
        .filter((u) => u.pathname === '/api/chat/conversations')
        .at(-1)!;
      expect(last.searchParams.get('assigned')).toBe('true');
      expect(last.searchParams.get('is_closed')).toBe('false');
    });
    const labels = availableViews().map((v) => v.label);
    expect(labels).toContain('Todas');
    expect(labels).toContain('Equipo');
  });
});
