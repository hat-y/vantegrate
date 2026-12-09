// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { COUNTS, FOLDER, conversationDto, problem, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleInbox } = await import('../ChatConsoleInbox');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');

const ANA = '0190f3c2-0000-7000-8000-000000000001';
const ALL: ChatConversationDto[] = [
  conversationDto('c1', { isUnread: true, needsHumanIntervention: true, lastMessagePreview: 'Mi pedido no llegó' }),
  conversationDto('c2', { isHumanInTheLoop: true, assignedUserId: ANA, assignedUserName: 'Ana Molina' }),
  conversationDto('c3'),
];
const MINE = [ALL[1]];

const fetchMock = vi.fn();
let listReply: (params: URLSearchParams) => { status?: number; body: unknown };

/** The backend: the list answers what its filters ask for. */
function backend(url: string) {
  const u = new URL(url, 'http://localhost');
  if (u.pathname === '/api/chat/conversations') return reply(listReply(u.searchParams));
  if (u.pathname === '/api/chat/views/counts') return reply({ body: COUNTS });
  if (u.pathname === '/api/chat/folders') return reply({ body: { folders: [FOLDER] } });
  return reply({ status: 404, body: {} });
}
const listCalls = () =>
  fetchMock.mock.calls.map(([u]) => new URL(u as string, 'http://localhost')).filter((u) => u.pathname === '/api/chat/conversations');

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  listReply = (p) => ({ body: { conversations: p.get('assigned_to') === 'me' ? MINE : ALL } });
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const inbox = () =>
  renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox />}>
      <div />
    </ChatConsoleLayout>,
  );
const rows = () => screen.getAllByRole('link').map((a) => a.textContent ?? '');

describe('view bar wired to the T61 API', () => {
  it('shows the counts of GET /api/chat/views/counts and no number for Todas', async () => {
    inbox();
    for (const name of ['Mías, 2', 'Sin asignar, 3', 'Necesitan persona, 1', 'Con el agente, 4', 'No leídas, 1', 'Abiertas, 5']) {
      expect(await screen.findByRole('button', { name })).toBeTruthy();
    }
    // The API has no total: the bar shows no number instead of the loaded page size.
    const bar = within(screen.getByRole('navigation', { name: 'Vistas de la bandeja' }));
    expect(bar.getByRole('button', { name: 'Todas' }).textContent).toBe('Todas');
  });

  it('selecting a view re-queries the list with its filters and shows only those rows', async () => {
    inbox();
    await screen.findByRole('button', { name: 'Mías, 2' });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(listCalls()[0].searchParams.get('assigned_to')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Mías, 2' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('Contacto c2');
    const mine = listCalls().find((u) => u.searchParams.get('assigned_to') === 'me');
    expect(mine?.searchParams.get('is_closed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Mías, 2' }).getAttribute('aria-current')).toBe('true');
  });

  it.each([
    ['Sin asignar, 3', { unassigned: 'true', is_closed: 'false' }],
    ['No leídas, 1', { unread: 'true', is_closed: 'false' }],
    ['Necesitan persona, 1', { needs_human: 'true', is_closed: 'false' }],
    ['Con el agente, 4', { is_hitl: 'false', is_closed: 'false' }],
    ['Abiertas, 5', { is_closed: 'false' }],
  ])('%s asks the API for %j', async (name, expected) => {
    inbox();
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(1));
    const last = listCalls().at(-1)!;
    for (const [k, v] of Object.entries(expected)) expect(last.searchParams.get(k)).toBe(v);
  });

  it('lists the folders the API exposes in the rail', async () => {
    inbox();
    expect(await screen.findByRole('button', { name: /Reclamos/ })).toBeTruthy();
  });

  it('says so when the list cannot be loaded', async () => {
    listReply = () => problem(503, 'MODULE_NOT_LICENSED', 'no licence');
    inbox();
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo cargar la lista de conversaciones.');
  });
});

describe('unread and assignee in the dense list', () => {
  it('marks the unread conversation and shows the assignee initials', async () => {
    inbox();
    const unread = await screen.findByRole('link', { name: /Contacto c1/ });
    expect(unread.querySelector('[aria-label="No leída"]')).toBeTruthy();
    expect(within(unread).getByText('Contacto c1').className).toContain('font-bold');
    const read = screen.getByRole('link', { name: /Contacto c3/ });
    expect(read.querySelector('[aria-label="No leída"]')).toBeNull();
    expect(within(read).getByText('Contacto c3').className).not.toContain('font-bold');

    const assigned = screen.getByRole('link', { name: /Contacto c2/ });
    const badge = assigned.querySelector('[aria-label="Asignada a Ana Molina"]');
    expect(badge?.textContent).toBe('AM');
    expect(read.querySelector('[aria-label^="Asignada a"]')).toBeNull();
  });
});
