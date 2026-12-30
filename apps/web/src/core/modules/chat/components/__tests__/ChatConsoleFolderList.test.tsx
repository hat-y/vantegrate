// @vitest-environment jsdom

/** A folder of the console shows all its conversations, asked to the server (S11). */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationDto } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { COUNTS, FOLDER, conversationDto, problem, reply } from './chatApiFixtures';

const nav = vi.hoisted(() => ({ pathname: '/sellium/chat-console', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: nav.replace, prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set([
      'tool.chat-console-read:execute',
      'tool.chat-console-send:execute',
      'tool.chat-folders:execute',
      'setup:manage',
    ]),
    roleKey: 'admin',
    loading: false,
    error: null,
  }),
}));

const { default: ChatConsoleInbox } = await import('../ChatConsoleInbox');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { CHAT_FOLDERS_GRANT } = await import('@/core/setup/permissions/featureCatalog');
const { POLL_MS } = await import('@/core/modules/chat/lib/chatConsoleQueries');

const OTHER = { ...FOLDER, id: '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a02', key: 'ventas', label: 'Ventas', sortOrder: 20 };
const PAGE = 2;

/** The backend: the conversations it has, filtered by `folder` and paged by two. */
let db: ChatConversationDto[];
/** Holds the answer of a list request until released. */
let hold: (url: URL) => boolean;
let held: { url: URL; release: () => void }[];
let moveReply: () => Promise<{ status?: number; body: unknown }>;
const fetchMock = vi.fn();

async function backend(url: string, init?: RequestInit) {
  const u = new URL(url, 'http://localhost');
  if (u.pathname === '/api/chat/conversations') {
    const folder = u.searchParams.get('folder');
    const rows = db.filter((c) => !folder || (folder === 'none' ? !c.folderId : c.folderId === folder));
    const from = Number(u.searchParams.get('cursor') ?? 0);
    const body = {
      conversations: rows.slice(from, from + PAGE),
      nextCursor: rows.length > from + PAGE ? String(from + PAGE) : undefined,
    };
    if (hold(u)) await new Promise<void>((release) => held.push({ url: u, release }));
    return reply({ body });
  }
  if (u.pathname === '/api/chat/views/counts') return reply({ body: COUNTS });
  if (u.pathname === '/api/chat/folders') {
    return reply({ body: { folders: [FOLDER, OTHER], unfiledCount: 3 } });
  }
  if (u.pathname.startsWith('/api/chat/folder/')) {
    const answer = await moveReply();
    if (!answer.status || answer.status < 400) {
      const id = u.pathname.split('/').pop();
      const { folderId } = JSON.parse(String(init?.body)) as { folderId: string | null };
      db = db.map((c) => (c.id === id ? { ...c, folderId: folderId ?? undefined } : c));
    }
    return reply(answer);
  }
  if (u.pathname.startsWith('/api/setup/chat-folders/')) return reply({ body: {} });
  return reply({ status: 404, body: {} });
}

const lists = () =>
  fetchMock.mock.calls
    .map(([u]) => new URL(u as string, 'http://localhost'))
    .filter((u) => u.pathname === '/api/chat/conversations')
    .map((u) => {
      u.searchParams.delete('limit');
      return u.search;
    });

const names = () =>
  within(screen.getByTestId('chat-list-scroll'))
    .queryAllByRole('link')
    .map((a) => /Contacto ([a-z]\d)/.exec(a.textContent ?? '')?.[1]);
const shows = (...ids: string[]) => waitFor(() => expect(names()).toEqual(ids));
const chip = (label: string) =>
  within(screen.getByRole('group', { name: 'Carpetas' })).getByRole('button', { name: new RegExp(`^${label}`) });
const count = () =>
  screen.getAllByRole('status').map((s) => s.textContent).find((t) => /conversaci|resultado/.test(t ?? ''));
const listText = () => screen.getByTestId('chat-list-scroll').textContent ?? '';

function visit(url: string) {
  window.history.replaceState(null, '', url);
  nav.pathname = window.location.pathname;
}

const inbox = (props: React.ComponentProps<typeof ChatConsoleInbox> = {}) => (
  <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox {...props} />}>
    <div />
  </ChatConsoleLayout>
);

async function open(props: React.ComponentProps<typeof ChatConsoleInbox> = {}) {
  renderWithQuery(inbox(props));
  await shows('a1', 'u1');
  await screen.findByRole('button', { name: /Reclamos · 2/ });
}

function dragTo(id: string, target: string) {
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (k: string, v: string) => data.set(k, v),
    getData: (k: string) => data.get(k) ?? '',
    setDragImage: () => {},
    effectAllowed: '',
    dropEffect: '',
  };
  const link = screen.getByRole('link', { name: new RegExp(`Contacto ${id}`) });
  fireEvent.dragStart(link.closest('[draggable]')!, { dataTransfer });
  fireEvent.dragOver(chip(target), { dataTransfer });
  fireEvent.drop(chip(target), { dataTransfer });
}

beforeEach(() => {
  expect(CHAT_FOLDERS_GRANT).toBe('tool.chat-folders:execute');
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  visit('/sellium/chat-console');
  // jsdom has no Web Animations: the drop target pulses with it.
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn() })) as never;
  // «Todas» has two pages: the folder `OTHER` is only beyond the first one.
  db = [
    conversationDto('a1', { folderId: FOLDER.id }),
    conversationDto('u1'),
    conversationDto('b1', { folderId: OTHER.id }),
    conversationDto('b2', { folderId: OTHER.id }),
    conversationDto('b3', { folderId: OTHER.id }),
    conversationDto('u2'),
  ];
  hold = () => false;
  held = [];
  moveReply = async () => ({ body: {} });
  nav.replace.mockReset();
  fetchMock.mockReset().mockImplementation(backend);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a folder shows all its conversations (S11)', () => {
  it('asks the server for the folder and loads more inside it', async () => {
    await open();
    expect(lists()).toEqual(['']);
    fireEvent.click(chip('Ventas'));
    await shows('b1', 'b2');
    expect(lists().at(-1)).toBe(`?folder=${OTHER.id}`);
    expect(count()).toBe('2+ conversaciones');
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await shows('b1', 'b2', 'b3');
    expect(lists().at(-1)).toBe(`?folder=${OTHER.id}&cursor=2`);
    expect(count()).toBe('3 conversaciones');
    expect(window.location.search).toBe('');
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('asks «Sin carpeta» as folder=none, and «Todas» as before', async () => {
    await open();
    fireEvent.click(chip('Sin carpeta'));
    await shows('u1', 'u2');
    expect(lists().at(-1)).toBe('?folder=none');
    fireEvent.click(chip('Todas'));
    await shows('a1', 'u1');
    expect(lists().at(-1)).toBe('');
  });

  it('keeps the rows while the folder loads, without claiming a count for them', async () => {
    await open();
    hold = (u) => u.searchParams.has('folder');
    fireEvent.click(chip('Ventas'));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(names()).toEqual(['a1', 'u1']);
    expect(count()).toBe('— conversaciones');
    // The next page of the previous folder is not offered.
    expect(screen.queryByRole('button', { name: 'Cargar más' })).toBeNull();
    await act(async () => held[0]!.release());
    await shows('b1', 'b2');
  });

  it('never says there is nothing while a folder loads after an empty one', async () => {
    db = db.filter((c) => c.folderId !== FOLDER.id).concat(conversationDto('z9'));
    renderWithQuery(inbox());
    await shows('u1', 'b1');
    await screen.findByRole('button', { name: /Reclamos/ });
    fireEvent.click(chip('Reclamos'));
    await waitFor(() => expect(listText()).toBe('Sin resultados'));
    hold = (u) => u.searchParams.get('folder') === OTHER.id;
    fireEvent.click(chip('Ventas'));
    await waitFor(() => expect(held).toHaveLength(1));
    expect(listText()).toBe('Cargando conversaciones…');
    await act(async () => held[0]!.release());
    await shows('b1', 'b2');
  });

  it('a late answer of another folder never wins', async () => {
    await open();
    hold = (u) => u.searchParams.has('folder');
    fireEvent.click(chip('Reclamos'));
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(chip('Ventas'));
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => held[1]!.release());
    await shows('b1', 'b2');
    await act(async () => held[0]!.release());
    expect(names()).toEqual(['b1', 'b2']);
  });

  it('a chat moved out leaves at once and comes back if the move fails', async () => {
    await open();
    fireEvent.click(chip('Ventas'));
    await shows('b1', 'b2');
    let answer!: (r: { status: number; body: unknown }) => void;
    moveReply = () => new Promise((resolve) => (answer = resolve));
    dragTo('b1', 'Reclamos');
    await shows('b2');
    await act(async () => answer(problem(500, 'INTERNAL', 'x')));
    await shows('b1', 'b2');
    expect(screen.getByRole('alert').textContent).toBeTruthy();
  });

  it('a moved chat stays out, and the next of the folder takes its place', async () => {
    await open();
    fireEvent.click(chip('Ventas'));
    await shows('b1', 'b2');
    dragTo('b1', 'Sin carpeta');
    await shows('b2', 'b3');
    fireEvent.click(chip('Sin carpeta'));
    await shows('u1', 'b1');
  });

  it('a chat moved into a folder already seen appears in it', async () => {
    await open();
    fireEvent.click(chip('Reclamos'));
    await shows('a1');
    fireEvent.click(chip('Todas'));
    await shows('a1', 'u1');
    dragTo('u1', 'Reclamos');
    await waitFor(() => expect(screen.getByRole('link', { name: /Contacto u1/ })).toBeTruthy());
    fireEvent.click(chip('Reclamos'));
    await shows('a1', 'u1');
  });

  it('the poll drops a chat that somebody else moved out of the folder', async () => {
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(chip('Reclamos'));
    await shows('a1');
    db = db.map((c) => (c.id === 'a1' ? { ...c, folderId: OTHER.id } : c));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await shows();
  });

  it('archiving the chosen folder goes back to «Todas»', async () => {
    await open();
    fireEvent.click(chip('Reclamos'));
    await shows('a1');
    db = db.map((c) => (c.id === 'a1' ? { ...c, folderId: undefined } : c));
    fireEvent.contextMenu(chip('Reclamos'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar' }));
    await shows('a1', 'u1');
    expect(chip('Todas').getAttribute('aria-pressed')).toBe('true');
    expect(lists().at(-1)).toBe('');
  });

  it('keeps the folder with a view and a search, and counts the folders without it', async () => {
    await open();
    fireEvent.click(chip('Ventas'));
    await shows('b1', 'b2');
    fireEvent.click(screen.getByRole('button', { name: 'Mías, 2' }));
    await waitFor(() =>
      expect(lists().at(-1)).toBe(`?assigned_to=me&is_closed=false&folder=${OTHER.id}`),
    );
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ana' } });
    await waitFor(() => expect(lists().at(-1)).toBe(`?search=ana&folder=${OTHER.id}`));
    await waitFor(() => expect(count()).toBe('2+ resultados en la carpeta'));
    fireEvent.click(chip('Sin carpeta'));
    await waitFor(() => expect(count()).toBe('2 resultados sin carpeta'));
    const counted = fetchMock.mock.calls
      .map(([u]) => String(u))
      .filter((u) => u.startsWith('/api/chat/folders'));
    expect(counted.length).toBeGreaterThan(1);
    expect(counted.filter((u) => u.includes('folder='))).toEqual([]);
  });

  it('does the same under Arconte', async () => {
    visit('/arconte/consola?view=review');
    await open({ mode: 'arconte', basePath: '/arconte/consola' });
    fireEvent.click(chip('Ventas'));
    await shows('b1', 'b2');
    expect(lists().at(-1)).toBe(`?scope=arconte&view=review&folder=${OTHER.id}`);
  });

  it('does the same from the phone sheet', async () => {
    setViewport(390);
    setFrameWidth(390);
    renderWithQuery(inbox());
    await shows('a1', 'u1');
    fireEvent.click(await screen.findByRole('button', { hidden: true, name: /^Carpeta:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Carpetas' })).getByRole('button', { name: /^Ventas/ }));
    await shows('b1', 'b2');
    expect(lists().at(-1)).toBe(`?folder=${OTHER.id}`);
  });
});
