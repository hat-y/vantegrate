// @vitest-environment jsdom

/**
 * The console keeps its context: opening a conversation and going back keep
 * `view` and `q`, and the folder counts follow what the list is asking for.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { COUNTS, FOLDER, NOW, conversationDto, reply } from './chatApiFixtures';

const nav = vi.hoisted(() => ({
  pathname: '/sellium/chat-console',
  replace: vi.fn(),
  prefetch: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: nav.replace, prefetch: nav.prefetch }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.chat-console-read:execute', 'tool.chat-console-send:execute']),
    roleKey: 'agent',
    loading: false,
    error: null,
  }),
}));

const { default: ChatConsoleInbox, SEARCH_DEBOUNCE_MS } = await import('../ChatConsoleInbox');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');
const { default: BackToList } = await import('../BackToList');

const ROWS = [conversationDto('c1'), conversationDto('c2')];
const fetchMock = vi.fn();
/** Folder counts the backend answers for a folders query string. */
let folderCounts: (query: string) => { count: number; unfiled: number };

function backend(url: string) {
  const u = new URL(url, 'http://localhost');
  if (u.pathname === '/api/chat/conversations') return reply({ body: { conversations: ROWS } });
  if (u.pathname === '/api/chat/views/counts') return reply({ body: COUNTS });
  if (u.pathname === '/api/chat/folders') {
    const { count, unfiled } = folderCounts(u.search);
    return reply({ body: { folders: [{ ...FOLDER, conversationCount: count }], unfiledCount: unfiled } });
  }
  if (u.pathname.startsWith('/api/chat/folder/')) return reply({ body: {} });
  return reply({ status: 404, body: {} });
}

const folderQueries = () =>
  fetchMock.mock.calls
    .map(([u]) => new URL(u as string, 'http://localhost'))
    .filter((u) => u.pathname === '/api/chat/folders')
    .map((u) => u.search);

function visit(url: string) {
  window.history.replaceState(null, '', url);
  nav.pathname = window.location.pathname;
}

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  visit('/sellium/chat-console');
  folderCounts = () => ({ count: 2, unfiled: 8 });
  nav.replace.mockReset();
  nav.prefetch.mockReset();
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const inbox = (props: React.ComponentProps<typeof ChatConsoleInbox> = {}) => (
  <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox {...props} />}>
    <div />
  </ChatConsoleLayout>
);
const row = (name: RegExp) => screen.findByRole('link', { name });
const searchBox = () => screen.getByRole('searchbox', { name: 'Buscar en todas las conversaciones' });

describe('opening a conversation keeps view and search (S1)', () => {
  it('the row link and its prefetch carry view and q, and nothing else', async () => {
    visit('/sellium/chat-console?view=mine&q=ana&foo=1');
    renderWithQuery(inbox());
    const link = await row(/Contacto c1/);
    expect(link.getAttribute('href')).toBe('/sellium/chat-console/c1?view=mine&q=ana');
    fireEvent.mouseEnter(link);
    expect(nav.prefetch).toHaveBeenCalledWith('/sellium/chat-console/c1?view=mine&q=ana');
  });

  it('does the same under Arconte', async () => {
    visit('/arconte/consola?view=review&q=ana');
    renderWithQuery(inbox({ mode: 'arconte', basePath: '/arconte/consola' }));
    expect((await row(/Contacto c1/)).getAttribute('href')).toBe('/arconte/consola/c1?view=review&q=ana');
  });

  it('keeps a clean address for Todas without a search', async () => {
    visit('/sellium/chat-console?view=all');
    renderWithQuery(inbox());
    expect((await row(/Contacto c1/)).getAttribute('href')).toBe('/sellium/chat-console/c1');
  });

  it('keeps the open row highlighted with the query in the address', async () => {
    visit('/sellium/chat-console/c2?view=mine');
    renderWithQuery(inbox());
    expect((await row(/Contacto c2/)).getAttribute('aria-current')).toBe('true');
  });

  it('a row opened before the debounce keeps the typed term and is not replaced by the list', async () => {
    const view = renderWithQuery(inbox());
    await row(/Contacto c1/);
    vi.useFakeTimers();
    fireEvent.change(searchBox(), { target: { value: 'ana' } });
    const link = screen.getByRole('link', { name: /Contacto c1/ });
    expect(link.getAttribute('href')).toBe('/sellium/chat-console/c1?q=ana');
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    // The list entry gets the term too, so the browser's back button keeps it.
    // At once: a router navigation would lose the race against the link's own.
    expect(window.location.pathname + window.location.search).toBe('/sellium/chat-console?q=ana');
    visit('/sellium/chat-console/c1?q=ana');
    view.rerender(inbox());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS * 2);
    });
    expect(nav.replace).not.toHaveBeenCalled();
    expect((searchBox() as HTMLInputElement).value).toBe('ana');
  });

  it('the pending search writes on the address the person is on by then', async () => {
    const view = renderWithQuery(inbox());
    await row(/Contacto c1/);
    vi.useFakeTimers();
    fireEvent.change(searchBox(), { target: { value: 'ana' } });
    visit('/sellium/chat-console/c1');
    view.rerender(inbox());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    });
    expect(nav.replace.mock.calls.map(([url]) => url)).toEqual(['/sellium/chat-console/c1?q=ana']);
  });

  it('the phone way back from the thread keeps view and q', async () => {
    visit('/sellium/chat-console/c1?view=mine&q=ana&foo=1');
    setViewport(390);
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<div />}>
        <ChatConversationBody
          conversationId="c1"
          initialMessages={[]}
          isHumanInTheLoop={false}
          lastMessageDate={NOW}
          channel="Whatsapp"
          contactTitle="Carolina"
          contactSubtitle={null}
          rating={null}
          needsHumanIntervention={false}
          isClosed={false}
        />
      </ChatConsoleLayout>,
    );
    const back = await screen.findByRole('link', { name: 'Volver a las conversaciones' });
    expect(back.getAttribute('href')).toBe('/sellium/chat-console?view=mine&q=ana');
  });

  it('the way back of a thread that failed to load keeps view and q', () => {
    visit('/arconte/consola/c1?view=review&q=ana');
    renderWithQuery(<BackToList basePath="/arconte/consola">Volver</BackToList>);
    expect(screen.getByRole('link', { name: 'Volver' }).getAttribute('href')).toBe(
      '/arconte/consola?view=review&q=ana',
    );
  });
});

describe('folder counts follow the list (S2)', () => {
  it.each([
    ['/sellium/chat-console', '', {}],
    ['/sellium/chat-console?view=mine', '?assigned_to=me&is_closed=false', {}],
    // A search looks in every view: the folders are asked the same way.
    ['/sellium/chat-console?view=mine&q=ana', '?search=ana', {}],
    ['/arconte/consola', '?scope=arconte', { mode: 'arconte' as const }],
    ['/arconte/consola?view=review&q=ana', '?scope=arconte&search=ana', { mode: 'arconte' as const }],
    ['/arconte/consola?view=review', '?scope=arconte&view=review', { mode: 'arconte' as const }],
  ])('%s asks the folders with %s', async (url, query, props) => {
    visit(url);
    renderWithQuery(inbox(props));
    await screen.findByRole('button', { name: /Sin carpeta · 8/ });
    expect(folderQueries()).toEqual([query]);
  });

  it('keeps the counts on screen while the next ones load, and ignores a late answer of another view', async () => {
    const gates = new Map<string, () => void>();
    fetchMock.mockImplementation(async (url: string) => {
      const u = new URL(url, 'http://localhost');
      if (u.pathname === '/api/chat/folders' && u.search) {
        await new Promise<void>((resolve) => gates.set(u.search, resolve));
      }
      return backend(url);
    });
    folderCounts = (q) =>
      q.includes('assigned_to') ? { count: 1, unfiled: 0 } : q.includes('unread') ? { count: 0, unfiled: 1 } : { count: 2, unfiled: 8 };
    renderWithQuery(inbox());
    await screen.findByRole('button', { name: /Sin carpeta · 8/ });

    fireEvent.click(await screen.findByRole('button', { name: 'Mías, 2' }));
    await waitFor(() => expect(gates.size).toBe(1));
    expect(screen.getByRole('button', { name: /Sin carpeta · 8/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reclamos · 2/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'No leídas, 1' }));
    await waitFor(() => expect(gates.size).toBe(2));
    const [mine, unread] = [...gates.keys()];
    await act(async () => gates.get(unread)!());
    await screen.findByRole('button', { name: /Sin carpeta · 1/ });
    await act(async () => gates.get(mine)!());
    expect(screen.getByRole('button', { name: /Sin carpeta · 1/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reclamos · 0/ })).toBeTruthy();
  });

  it('says the counts are unknown when they fail for a new view, and keeps the folders', async () => {
    let failing = true;
    fetchMock.mockImplementation(async (url: string) =>
      failing && url.startsWith('/api/chat/folders?') ? reply({ status: 500, body: {} }) : backend(url),
    );
    renderWithQuery(inbox());
    await screen.findByRole('button', { name: /Sin carpeta · 8/ });
    fireEvent.click(await screen.findByRole('button', { name: 'Mías, 2' }));
    await screen.findByRole('button', { name: /Sin carpeta · —/ });
    expect(screen.getByRole('button', { name: /Reclamos · —/ })).toBeTruthy();
    failing = false;
    folderCounts = () => ({ count: 0, unfiled: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByRole('button', { name: /Sin carpeta · 1/ });
    expect(screen.getByRole('button', { name: /Reclamos · 0/ })).toBeTruthy();
  });

  it('moving a chat adjusts the counts and asks the server for them again', async () => {
    let moved = false;
    folderCounts = () => (moved ? { count: 3, unfiled: 7 } : { count: 2, unfiled: 8 });
    renderWithQuery(inbox());
    await screen.findByRole('button', { name: /Sin carpeta · 8/ });
    // jsdom has no Web Animations: the drop target pulses with it.
    HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn() })) as never;
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      setDragImage: () => {},
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart((await row(/Contacto c1/)).closest('[draggable]')!, { dataTransfer });
    const chip = screen.getByRole('button', { name: /Reclamos/ });
    fireEvent.dragOver(chip, { dataTransfer });
    moved = true;
    const before = folderQueries().length;
    fireEvent.drop(chip, { dataTransfer });
    await screen.findByRole('button', { name: /Sin carpeta · 7/ });
    expect(screen.getByRole('button', { name: /Reclamos · 3/ })).toBeTruthy();
    await waitFor(() => expect(folderQueries().length).toBeGreaterThan(before));
  });
});
