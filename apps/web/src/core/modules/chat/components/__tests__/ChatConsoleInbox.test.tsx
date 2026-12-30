// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { COUNTS, FOLDER, conversationDto, problem, reply } from './chatApiFixtures';

const nav = vi.hoisted(() => ({ replace: vi.fn(), prefetch: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: nav.replace, prefetch: nav.prefetch }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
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
  if (u.pathname === '/api/chat/folders') return reply({ body: { folders: [FOLDER], unfiledCount: 7 } });
  if (u.pathname === '/api/chat/operators') {
    const photoUrl = `/api/v1/users/${ANA}/photo?v=1`;
    return reply({ body: { operators: [{ id: ANA, name: 'Ana Molina', email: 'ana@x.com', photoUrl }], currentUserId: ANA } });
  }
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
  nav.replace.mockClear();
  nav.prefetch.mockClear();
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
const searchBox = () => screen.getByRole('searchbox', { name: 'Buscar en todas las conversaciones' });
const rows = () => screen.getAllByRole('link').map((a) => a.textContent ?? '');

describe('view bar wired to the T61 API', () => {
  it('shows the counts of GET /api/chat/views/counts, with Todas showing the open count', async () => {
    inbox();
    for (const name of ['Todas, 5', 'Mías, 2', 'Sin asignar, 3', 'Necesitan persona, 1', 'Con el agente, 4', 'No leídas, 1', 'Abiertas, 5']) {
      expect(await screen.findByRole('button', { name })).toBeTruthy();
    }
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
    expect(nav.replace.mock.calls.some(([url]) => String(url).includes('view=mine'))).toBe(true);
  });

  it('keeps the rows on screen while the next view is still loading', async () => {
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetchMock.mockImplementation(async (url: string) => {
      const u = new URL(url, 'http://localhost');
      if (u.pathname === '/api/chat/conversations' && u.searchParams.get('assigned_to') === 'me') {
        await gate;
        return reply({ body: { conversations: MINE } });
      }
      return backend(url);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Mías, 2' }));
    expect(screen.queryByText('Cargando conversaciones…')).toBeNull();
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().some((text) => text.includes('Contacto c1'))).toBe(true);
    release();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('Contacto c2');
  });

  it('prefetches a conversation when the pointer reaches its row', async () => {
    inbox();
    const row = await screen.findByRole('link', { name: /Contacto c1/ });
    fireEvent.mouseEnter(row);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/chat/conversations/c1')).toBe(true),
    );
    expect(nav.prefetch).toHaveBeenCalledWith('/sellium/chat-console/c1');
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

  it('shows the API unfiledCount on the rail, not the loaded page count', async () => {
    inbox();
    // 3 loaded rows are in no folder; the API says 7 conversations are.
    expect(await screen.findByRole('button', { name: /Sin carpeta · 7/ })).toBeTruthy();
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
    await waitFor(() =>
      expect(assigned.querySelector('[aria-label="Asignada a Ana Molina"] img')?.getAttribute('src')).toBe(
        `/api/users/${ANA}/photo?v=1`,
      ),
    );
    expect(read.querySelector('[aria-label^="Asignada a"]')).toBeNull();
  });
});

describe('paging with nextCursor', () => {
  const PAGE2 = [conversationDto('c4'), conversationDto('c5')];

  it('"Cargar más" asks for the next page with the cursor and appends it; no button on the last page', async () => {
    listReply = (p) =>
      p.get('cursor') === 'cur1' ? { body: { conversations: PAGE2 } } : { body: { conversations: ALL, nextCursor: 'cur1' } };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(listCalls()[0].searchParams.get('cursor')).toBeNull();
    expect(listCalls()[0].searchParams.get('limit')).toBe('100');

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(listCalls().at(-1)!.searchParams.get('cursor')).toBe('cur1');
    expect(rows()[3]).toContain('Contacto c4');
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
  });

  it('has no "Cargar más" when the API sends no nextCursor', async () => {
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
  });

  it('keeps the loaded rows and offers a retry when a page fails, without retrying by itself', async () => {
    listReply = (p) =>
      p.get('cursor') === 'cur1' ? problem(503, 'UPSTREAM_ERROR', 'boom') : { body: { conversations: ALL, nextCursor: 'cur1' } };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    expect((await screen.findByText('No se pudieron cargar más conversaciones.')).getAttribute('role')).toBe('alert');
    expect(rows()).toHaveLength(3);
    const failed = listCalls().filter((u) => u.searchParams.get('cursor') === 'cur1').length;
    await new Promise((r) => setTimeout(r, 100));
    expect(listCalls().filter((u) => u.searchParams.get('cursor') === 'cur1')).toHaveLength(failed);

    listReply = () => ({ body: { conversations: PAGE2 } });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(rows()).toHaveLength(5));
  });
});

describe('polling cost does not grow with "Cargar más"', () => {
  afterEach(() => vi.useRealTimers());

  it('a poll after loading 3 pages requests only the first page and keeps the loaded rows', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    listReply = (p) => {
      const cursor = p.get('cursor');
      if (cursor === 'cur2') return { body: { conversations: [conversationDto('c6')] } };
      if (cursor === 'cur1') return { body: { conversations: [conversationDto('c4'), conversationDto('c5')], nextCursor: 'cur2' } };
      return { body: { conversations: ALL, nextCursor: 'cur1' } };
    };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(6));

    const before = listCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const polled = listCalls().slice(before);
    expect(polled.length).toBeGreaterThan(0);
    expect(polled.every((u) => u.searchParams.get('cursor') === null)).toBe(true);
    expect(rows()).toHaveLength(6);
  });

  it('after a poll, "Cargar más" still asks for the cursor of the last loaded page', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let polled = false;
    listReply = (p) => {
      const cursor = p.get('cursor');
      if (cursor === 'cur1') return { body: { conversations: [conversationDto('c4')], nextCursor: 'cur2' } };
      if (cursor === 'cur2') return { body: { conversations: [conversationDto('c5')] } };
      return { body: { conversations: ALL, nextCursor: polled ? 'curX' : 'cur1' } };
    };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(4));

    polled = true;
    const before = listCalls().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    const loadMore = listCalls().filter((u) => u.searchParams.get('cursor') !== null);
    expect(loadMore.at(-1)?.searchParams.get('cursor')).toBe('cur2');
    expect(loadMore.some((u) => u.searchParams.get('cursor') === 'curX')).toBe(false);
  });

  it('a poll brings a new first-page conversation to the top without duplicating loaded rows', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let first = ALL;
    listReply = (p) =>
      p.get('cursor') === 'cur1' ? { body: { conversations: [conversationDto('c4')] } } : { body: { conversations: first, nextCursor: 'cur1' } };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(rows()).toHaveLength(4));

    first = [conversationDto('c9'), ...ALL.slice(0, 2)];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() => expect(rows()[0]).toContain('Contacto c9'));
    const names = rows().map((r) => /Contacto c\d/.exec(r)![0]);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain('Contacto c3');
    expect(names).toContain('Contacto c4');
  });
});

describe('search goes to the API', () => {
  it('sends the typed text as `search` (debounced, over all conversations) and shows what the API returns', async () => {
    // The API matches on more than the name (message text): the row has no "mi pedido" in its name.
    listReply = (p) =>
      p.get('search') === 'mi pedido' ? { body: { conversations: [ALL[2]] } } : { body: { conversations: ALL } };
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(await screen.findByRole('button', { name: 'Mías, 2' }));
    await waitFor(() => expect(listCalls().some((u) => u.searchParams.get('assigned_to') === 'me')).toBe(true));
    const before = listCalls().length;

    fireEvent.change(searchBox(), { target: { value: 'mi ' } });
    fireEvent.change(searchBox(), { target: { value: 'mi pedido' } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toContain('Contacto c3');
    const searches = listCalls().slice(before).filter((u) => u.searchParams.has('search'));
    // One request for the final text; the view filters do not apply to a search.
    expect(searches.map((u) => u.searchParams.get('search'))).toEqual(['mi pedido']);
    expect(searches[0].searchParams.get('assigned_to')).toBeNull();
  });

  it('clearing the search returns to the selected view', async () => {
    listReply = (p) => ({ body: { conversations: p.get('search') ? [ALL[2]] : ALL } });
    inbox();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.change(searchBox(), { target: { value: 'zzz' } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Borrar búsqueda' }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    // A poll for the old search key may still land after the clear; the view must settle on an
    // unfiltered request.
    await waitFor(() => expect(listCalls().at(-1)!.searchParams.has('search')).toBe(false));
  });
});

describe('deep link from the Sellium Panel (?view=)', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('opens the requested view and asks the API for its filter', async () => {
    window.history.replaceState(null, '', '/sellium/chat-console?view=mine');
    inbox();
    await waitFor(() => expect(listCalls().some((u) => u.searchParams.get('assigned_to') === 'me')).toBe(true));
    const mine = await screen.findByRole('button', { name: 'Mías, 2' });
    expect(mine.getAttribute('aria-current')).toBe('true');
  });

  it('ignores an unknown view and stays on Todas', async () => {
    window.history.replaceState(null, '', '/sellium/chat-console?view=nope');
    inbox();
    const all = await screen.findByRole('button', { name: 'Todas, 5' });
    expect(all.getAttribute('aria-current')).toBe('true');
    expect(listCalls().every((u) => u.searchParams.get('assigned_to') === null)).toBe(true);
  });
});
