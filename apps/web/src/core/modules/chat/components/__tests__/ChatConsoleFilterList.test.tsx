// @vitest-environment jsdom

/** The filter panel asks the server, and the search box says where it looks (S12, S13). */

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
    const wanted = folder?.split(',');
    const channels = u.searchParams.get('channel')?.split(',');
    const closed = u.searchParams.get('is_closed');
    const rows = db.filter(
      (c) =>
        (!wanted || (folder === 'any' ? !!c.folderId : wanted.includes(c.folderId ?? 'none'))) &&
        (!channels || channels.includes(c.channel)) &&
        (!closed || String(c.isClosed) === closed),
    );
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
  screen.getAllByRole('status').map((s) => s.textContent).find((t) => /conversaci|resultado|cargadas/.test(t ?? ''));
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

/** Adds one condition in the filter panel and applies it. */
function filterBy(field: string, value?: string, operator?: string) {
  fireEvent.click(screen.getByTestId('chat-filter-panel-trigger'));
  const panel = within(screen.getByRole('dialog', { name: 'Filtros' }));
  fireEvent.click(panel.getByTestId('filter-panel-add'));
  const fields = panel.getAllByRole('combobox', { name: /^Campo de la condición/ });
  fireEvent.change(fields.at(-1)!, { target: { value: field } });
  if (operator) {
    const operators = panel.getAllByRole('combobox', { name: /^Operador de/ });
    fireEvent.change(operators.at(-1)!, { target: { value: operator } });
  }
  if (value !== undefined) {
    const inputs = panel.queryAllByRole('combobox', { name: /^Valor de/ });
    const input = inputs.at(-1) ?? panel.getAllByRole('textbox', { name: /^Valor de/ }).at(-1)!;
    fireEvent.change(input, { target: { value } });
  }
  fireEvent.click(panel.getByTestId('filter-panel-apply'));
}

function clearFilters() {
  fireEvent.click(screen.getByTestId('chat-filter-panel-trigger'));
  fireEvent.click(screen.getByTestId('filter-panel-clear'));
}

const folderCounts = () =>
  fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/chat/folders'));

const searchBox = () => screen.getByRole('searchbox') as HTMLInputElement;
const says = () => {
  expect(searchBox().getAttribute('aria-label')).toBe(searchBox().placeholder);
  return searchBox().placeholder;
};

describe('the filter panel looks in every conversation (S13)', () => {
  it('asks the server, pages inside the filter and counts the folders with it', async () => {
    db = db.map((c) => (c.id.startsWith('b') ? { ...c, channel: 'Email' } : c));
    await open();
    filterBy('channel', 'Email');
    await shows('b1', 'b2');
    expect(lists().at(-1)).toBe('?channel=Email');
    expect(count()).toBe('2+ conversaciones');
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await shows('b1', 'b2', 'b3');
    expect(lists().at(-1)).toBe('?channel=Email&cursor=2');
    await waitFor(() => expect(folderCounts().at(-1)).toBe('/api/chat/folders?channel=Email'));
    clearFilters();
    await shows('a1', 'u1');
    expect(lists().at(-1)).toBe('');
  });

  it('«está vacío» and «no está vacío» of the folder are asked, and the counts leave the folder out', async () => {
    await open();
    filterBy('folderId', undefined, '__notnull');
    await shows('a1', 'b1');
    expect(lists().at(-1)).toBe('?folder=any');
    expect(says()).toBe('Buscar en las carpetas elegidas');
    clearFilters();
    filterBy('folderId', undefined, '__null');
    await shows('u1', 'u2');
    expect(lists().at(-1)).toBe('?folder=none');
    expect(says()).toBe('Buscar en Sin carpeta');
    expect(folderCounts().filter((u) => u.includes('folder='))).toEqual([]);
  });

  it('keeps the rows while the filter loads and says no number for them', async () => {
    await open();
    hold = (u) => u.searchParams.has('is_closed');
    filterBy('isClosed', 'true');
    await waitFor(() => expect(held).toHaveLength(1));
    expect(names()).toEqual(['a1', 'u1']);
    expect(count()).toBe('— conversaciones');
    await act(async () => held[0]!.release());
    await waitFor(() => expect(listText()).toBe('Sin resultados'));
    expect(count()).toBe('0 conversaciones');
  });

  it('a condition that contradicts the view filters the loaded rows, and the count says so', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Abiertas/ }));
    await waitFor(() => expect(lists().at(-1)).toBe('?is_closed=false'));
    filterBy('isClosed', 'true');
    await waitFor(() => expect(count()).toBe('0 entre las cargadas'));
    expect(lists().every((q) => !q.includes('is_closed=true'))).toBe(true);
  });

  it('a condition only the loaded rows can answer says «entre las cargadas»', async () => {
    await open();
    filterBy('displayName', 'Contacto a1', '__in');
    await shows('a1');
    expect(count()).toBe('1 entre las cargadas');
    expect(lists().at(-1)).toBe('');
  });

  it('a chat that stops matching leaves when the list is polled', async () => {
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    filterBy('isClosed', 'false');
    await shows('a1', 'u1');
    await waitFor(() => expect(lists().at(-1)).toBe('?is_closed=false'));
    db = db.map((c) => (c.id === 'a1' ? { ...c, isClosed: true } : c));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await shows('u1', 'b1');
  });
});

describe('the search box says where it looks (S12)', () => {
  it('names the chosen folder', async () => {
    await open();
    expect(says()).toBe('Buscar en todas las conversaciones');
    fireEvent.click(chip('Ventas'));
    expect(says()).toBe('Buscar en Ventas');
    fireEvent.click(chip('Sin carpeta'));
    expect(says()).toBe('Buscar en Sin carpeta');
    fireEvent.click(chip('Todas'));
    expect(says()).toBe('Buscar en todas las conversaciones');
  });

  it('keeps the text of Arconte', async () => {
    visit('/arconte/consola?view=review');
    await open({ mode: 'arconte', basePath: '/arconte/consola' });
    fireEvent.click(chip('Ventas'));
    expect(says()).toBe('Buscar proveedor, comprobante o código');
  });
});

/** Opens the panel; `add` starts a row on `field` with «es alguno de». */
function panelWith(add?: string) {
  fireEvent.click(screen.getByTestId('chat-filter-panel-trigger'));
  const panel = within(screen.getByRole('dialog', { name: 'Filtros' }));
  if (add) {
    fireEvent.click(panel.getByTestId('filter-panel-add'));
    fireEvent.change(panel.getByRole('combobox', { name: /^Campo de la condición/ }), { target: { value: add } });
    fireEvent.change(panel.getByRole('combobox', { name: /^Operador de/ }), { target: { value: '__in' } });
  }
  return panel;
}

type Panel = ReturnType<typeof panelWith>;
const choices = (panel: Panel, field: string) =>
  within(panel.getByRole('group', { name: `Valor de ${field}` }));
const tick = (panel: Panel, field: string, ...labels: string[]) =>
  labels.forEach((name) => fireEvent.click(choices(panel, field).getByRole('checkbox', { name })));
const ticked = (panel: Panel, field: string) =>
  choices(panel, field)
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked)
    .map((box) => box.closest('label')!.textContent);
const applyPanel = (panel: Panel) => fireEvent.click(panel.getByTestId('filter-panel-apply'));
const pressedChips = () =>
  ['Todas', 'Sin carpeta', 'Reclamos', 'Ventas'].filter((l) => chip(l).getAttribute('aria-pressed') === 'true');

describe('«es alguno de» lets the person choose several (S17)', () => {
  it('asks for every ticked folder, reads them back and lets one be unticked', async () => {
    await open();
    let panel = panelWith('folderId');
    expect(choices(panel, 'Carpeta').getAllByRole('checkbox').map((b) => b.closest('label')!.textContent)).toEqual([
      'Sin carpeta',
      'Reclamos',
      'Ventas',
    ]);
    expect(panel.getByText('Una condición está sin completar y no se aplicará.')).toBeTruthy();
    tick(panel, 'Carpeta', 'Ventas', 'Reclamos');
    applyPanel(panel);
    await shows('a1', 'b1');
    expect(lists().at(-1)).toBe(`?folder=${encodeURIComponent(`${FOLDER.id},${OTHER.id}`)}`);
    expect(count()).toBe('2+ conversaciones');
    expect(says()).toBe('Buscar en las carpetas elegidas');
    expect(pressedChips()).toEqual(['Reclamos', 'Ventas']);
    expect(folderCounts().filter((u) => u.includes('folder='))).toEqual([]);

    panel = panelWith();
    expect(ticked(panel, 'Carpeta')).toEqual(['Reclamos', 'Ventas']);
    tick(panel, 'Carpeta', 'Reclamos');
    applyPanel(panel);
    await shows('b1', 'b2');
    expect(lists().at(-1)).toBe(`?folder=${OTHER.id}`);
    expect(pressedChips()).toEqual(['Ventas']);
  });

  it('a chip chooses only its folder and «Todas» clears the condition', async () => {
    await open();
    const panel = panelWith('folderId');
    tick(panel, 'Carpeta', 'Reclamos', 'Ventas');
    applyPanel(panel);
    await waitFor(() => expect(pressedChips()).toEqual(['Reclamos', 'Ventas']));
    fireEvent.click(chip('Reclamos'));
    expect(pressedChips()).toEqual(['Reclamos']);
    await shows('a1');
    fireEvent.click(chip('Todas'));
    expect(pressedChips()).toEqual(['Todas']);
    await shows('a1', 'u1');
    expect(screen.getByTestId('chat-filter-panel-trigger').getAttribute('aria-label')).toMatch(/^Más filtros/);
  });

  it('«Sin carpeta» goes together with a folder', async () => {
    await open();
    const panel = panelWith('folderId');
    tick(panel, 'Carpeta', 'Sin carpeta', 'Ventas');
    applyPanel(panel);
    await shows('u1', 'b1');
    expect(lists().at(-1)).toBe(`?folder=${encodeURIComponent(`none,${OTHER.id}`)}`);
    expect(pressedChips()).toEqual(['Sin carpeta', 'Ventas']);
    expect(ticked(panelWith(), 'Carpeta')).toEqual(['Sin carpeta', 'Ventas']);
  });

  it('asks for several channels, and nothing ticked is no condition', async () => {
    db = db.map((c) => (c.id === 'u1' ? { ...c, channel: 'Email' } : c.id === 'b1' ? { ...c, channel: 'Web' } : c));
    await open();
    let panel = panelWith('channel');
    tick(panel, 'Canal', 'Web', 'Correo');
    applyPanel(panel);
    await shows('u1', 'b1');
    expect(lists().at(-1)).toBe('?channel=Email%2CWeb');
    expect(count()).toBe('2 conversaciones');

    panel = panelWith();
    expect(ticked(panel, 'Canal')).toEqual(['Correo', 'Web']);
    tick(panel, 'Canal', 'Web', 'Correo');
    applyPanel(panel);
    await shows('a1', 'u1');
    expect(screen.getByTestId('chat-filter-panel-trigger').getAttribute('aria-label')).toMatch(/^Más filtros/);
  });

  it('changing the operator starts the value again', async () => {
    await open();
    const panel = panelWith('folderId');
    tick(panel, 'Carpeta', 'Ventas');
    fireEvent.change(panel.getByRole('combobox', { name: /^Operador de/ }), { target: { value: '__eq' } });
    expect((panel.getByRole('combobox', { name: 'Valor de Carpeta' }) as HTMLSelectElement).value).toBe('');
    fireEvent.change(panel.getByRole('combobox', { name: /^Operador de/ }), { target: { value: '__in' } });
    expect(ticked(panel, 'Carpeta')).toEqual([]);
  });

  it('on a phone, the sheet marks every chosen folder', async () => {
    setViewport(390);
    setFrameWidth(390);
    renderWithQuery(inbox());
    await shows('a1', 'u1');
    await screen.findByRole('button', { name: /^Carpeta: Todas/ });
    const panel = panelWith('folderId');
    const box = choices(panel, 'Carpeta').getByRole('checkbox', { name: 'Ventas' });
    expect(box.closest('label')!.className).toContain('min-h-11');
    tick(panel, 'Carpeta', 'Reclamos', 'Ventas');
    applyPanel(panel);
    await shows('a1', 'b1');
    fireEvent.click(screen.getByRole('button', { name: 'Carpeta: Reclamos, Ventas' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Carpetas' }));
    const pressed = () =>
      sheet
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.textContent?.split(' · ')[0]);
    expect(pressed()).toEqual(['Reclamos', 'Ventas']);
    fireEvent.click(sheet.getByRole('button', { name: /^Ventas/ }));
    await screen.findByRole('button', { name: 'Carpeta: Ventas' });
    await shows('b1', 'b2');
  });

  it.each([
    ['está vacío', undefined, '__null', 'Buscar en Sin carpeta'],
    ['es igual a', OTHER.id, '__eq', 'Buscar en Ventas'],
  ])('«Quitar todo» takes off a folder asked with «%s»', async (_, value, operator, asked) => {
    await open();
    filterBy('folderId', value, operator);
    await waitFor(() => expect(says()).toBe(asked));
    clearFilters();
    await waitFor(() => expect(says()).toBe('Buscar en todas las conversaciones'));
    expect(pressedChips()).toEqual(['Todas']);
  });

  it('«no está vacío» marks no chip: neither «Todas» nor one folder is what is asked', async () => {
    await open();
    filterBy('folderId', undefined, '__notnull');
    await waitFor(() => expect(says()).toBe('Buscar en las carpetas elegidas'));
    expect(pressedChips()).toEqual([]);
  });

  it('Escape closes the panel back to its button', async () => {
    await open();
    const panel = panelWith('folderId');
    fireEvent.keyDown(choices(panel, 'Carpeta').getByRole('checkbox', { name: 'Ventas' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Filtros' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('chat-filter-panel-trigger'));
  });
});
