// @vitest-environment jsdom
// The console on a phone (390 px), and what the composer says when it cannot answer.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import type { ChatFolder, Conversation } from '@/core/modules/chat/lib/chatClient';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { FOLDER, NOW, OPERATORS, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
const ALL = [
  'setup:manage',
  'tool.chat-folders:execute',
  'tool.chat-console-read:execute',
  'tool.chat-console-send:execute',
  'tool.chat-console-take-control:execute',
  'tool.chat-console-return-control:execute',
  'tool.chat-console-transfer:execute',
];
let grants = ALL;
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(grants), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatInboxSidebar } = await import('../ChatInboxSidebar');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const fetchMock = vi.fn();
beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(390);
  setFrameWidth(390);
  grants = ALL;
  fetchMock.mockReset().mockImplementation(async (url: string) =>
    url === '/api/chat/operators' ? reply({ body: OPERATORS }) : reply({ status: 404, body: {} }),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const thread = (over: Partial<React.ComponentProps<typeof ChatConversationBody>> = {}) =>
  renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop
        lastMessageDate={NOW}
        channel="Whatsapp"
        contactTitle="Carolina Benítez"
        contactSubtitle="+54 9 34 1555-0142"
        rating={null}
        needsHumanIntervention={false}
        isClosed={false}
        {...over}
      />
    </ChatConsoleLayout>,
  );

const CLOSED = 'La ventana de respuesta se cerró. El contacto tiene que escribir primero.';
const box = () => screen.queryByRole('textbox', { name: 'Mensaje' });
const send = () => screen.queryByRole('button', { name: 'Enviar mensaje' });

describe('a conversation that cannot be answered says it once, where the box is', () => {
  it('closed window: one sentence and no band, box or button', () => {
    thread({ replyWindow: { open: false } });
    expect(screen.getAllByText(CLOSED)).toHaveLength(1);
    expect(screen.queryByTestId('reply-window-strip')).toBeNull();
    expect(box()).toBeNull();
    expect(send()).toBeNull();
    expect(screen.queryByText(/Enter envía/)).toBeNull();
    expect(screen.queryByText(/Pasaron más de 24 h/)).toBeNull();
  });

  it('old conversation without control: the 24 h sentence only', () => {
    thread({ isHumanInTheLoop: false, lastMessageDate: '2020-01-01T00:00:00Z' });
    expect(screen.getAllByText('Pasaron más de 24 h desde la última actividad. No se puede tomar el control.')).toHaveLength(1);
    expect(box()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tomar el control' })).toBeNull();
  });

  it('old conversation with control: says why, no dead box', () => {
    thread({ lastMessageDate: '2020-01-01T00:00:00Z' });
    expect(screen.getAllByText(CLOSED)).toHaveLength(1);
    expect(box()).toBeNull();
  });

  it('needs control: the button that takes it is right there', async () => {
    thread({ isHumanInTheLoop: false });
    expect(box()).toBeNull();
    expect(screen.queryByText(/arriba a la derecha/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tomar el control' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/chat/hitl/c1', expect.objectContaining({ method: 'PUT' })));
  });

  it('a return that fails says so', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/chat/hitl/c1' ? reply({ status: 500, body: {} }) : reply({ body: OPERATORS }),
    );
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Devolver' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy();
  });

  it('closed window with recent activity: the bot can still be stopped, from the header', async () => {
    thread({ isHumanInTheLoop: false, replyWindow: { open: false } });
    expect(screen.getAllByText(CLOSED)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/chat/hitl/c1', expect.objectContaining({ method: 'PUT' })));
  });

  it('cannot be taken again while the control is still being returned', async () => {
    fetchMock.mockImplementation((url: string) =>
      url === '/api/chat/hitl/c1' ? new Promise(() => {}) : Promise.resolve(reply({ body: OPERATORS })),
    );
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Devolver' }));
    const take = await screen.findByRole('button', { name: 'Tomar el control' });
    expect((take as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the focus in the box while a message is being sent, so the keyboard stays', async () => {
    let finish = (_: unknown) => {};
    fetchMock.mockImplementation((url: string) =>
      /messages/.test(url) ? new Promise((resolve) => (finish = resolve)) : Promise.resolve(reply({ body: OPERATORS })),
    );
    thread();
    const field = box() as HTMLTextAreaElement;
    field.focus();
    fireEvent.change(field, { target: { value: 'Hola' } });
    fireEvent.click(send()!);
    await waitFor(() => expect(send()!.getAttribute('aria-busy')).toBe('true'));
    expect(field.disabled).toBe(false);
    expect(field.readOnly).toBe(true);
    expect(document.activeElement).toBe(field);
    finish(reply({ body: { id: 'm9' } }));
  });

  it('a take that fails says so where the button is', async () => {
    thread({ isHumanInTheLoop: false });
    fireEvent.click(screen.getByRole('button', { name: 'Tomar el control' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tomar el control' })).toBeTruthy();
  });

  it('needs control and may not take it: says so without a button', () => {
    grants = ['tool.chat-console-send:execute'];
    thread({ isHumanInTheLoop: false });
    expect(screen.getByText('Para responder, alguien tiene que tomar el control. No tenés permiso para hacerlo.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tomar el control' })).toBeNull();
    expect(box()).toBeNull();
  });

  it('under control says who attends once, under the name', () => {
    thread({ replyWindow: { open: true, closesAt: new Date(Date.now() + 7_200_000).toISOString() } });
    expect(screen.queryByTestId('hitl-thread-banner')).toBeNull();
    expect(screen.getAllByText('Con una persona')).toHaveLength(1);
    expect(screen.getByTestId('thread-subtitle').getAttribute('title')).toBe('El bot no responde');
    expect(screen.getAllByText(/Podés responder durante/)).toHaveLength(1);
    expect(box()).not.toBeNull();
    expect(send()).not.toBeNull();
    expect(screen.queryByText(/Enter envía/)).toBeNull();
  });
});

describe('header of the thread on a phone', () => {
  it('gives the room to the name: the other actions are in the menu', async () => {
    thread({ callsEnabled: true });
    const heading = screen.getByRole('heading', { name: 'Carolina Benítez' });
    expect(heading.className).toContain('line-clamp-3');
    expect(heading.className).not.toContain('truncate');
    for (const name of ['Renombrar el contacto', 'Refrescar la conversación', 'Asignar', 'Llamar']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Refrescar la conversación' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Llamar' }).getAttribute('href')).toBe('tel:+5493415550142');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Asignar' }));
    expect(await screen.findByRole('dialog', { name: 'Asignar conversación' })).toBeTruthy();
  });

  it('renames from the menu, with the whole row for the name', () => {
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Renombrar el contacto' }));
    expect(screen.getByRole('textbox', { name: 'Nombre del contacto' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Más acciones' })).toBeNull();
  });

  it('says who has it assigned', () => {
    thread({ assignedUserId: OPERATORS.operators[1].id, assignedUserName: 'Bruno Paz' });
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    expect(screen.getByTestId('thread-menu-info').textContent).toContain('Asignada a Bruno Paz');
  });
});

describe('height of the console with the keyboard', () => {
  function viewport(height: number) {
    const vv = Object.assign(new EventTarget(), { height, offsetTop: 0 });
    vi.stubGlobal('visualViewport', vv);
    return vv;
  }
  const frame = () => screen.getByTestId('chat-console-frame');

  it('follows the visual viewport, below the minimum of the computer', () => {
    const vv = viewport(844);
    thread();
    expect(frame().style.height).toBe('844px');
    // iOS says it only on the visual viewport: window does not resize.
    act(() => {
      vv.height = 360;
      vv.dispatchEvent(new Event('resize'));
    });
    expect(frame().style.height).toBe('360px');
  });

  it('hides the bar of the phone while a text field of the chat has the focus', () => {
    vi.useFakeTimers();
    thread();
    const root = document.documentElement;
    expect(root.hasAttribute('data-chat-typing')).toBe(false);
    act(() => (box() as HTMLElement).focus());
    expect(root.hasAttribute('data-chat-typing')).toBe(true);
    act(() => (box() as HTMLElement).blur());
    act(() => void vi.advanceTimersByTime(200));
    expect(root.hasAttribute('data-chat-typing')).toBe(false);
  });
});

const conversation = (id: string, over: Partial<Conversation> = {}) =>
  ({ id, displayName: `Contacto ${id}`, channel: 'whatsapp', lastMessageDate: NOW, createdAt: NOW, updatedAt: NOW, folderId: null, ...over }) as unknown as Conversation;

const list = (folders: ChatFolder[] = [{ ...FOLDER, conversationCount: 1 } as ChatFolder]) =>
  renderWithQuery(
    <ChatConsoleLayout
      userKey="u1"
      sidebar={
        <ChatInboxSidebar
          conversations={[conversation('a', { folderId: FOLDER.id }), conversation('b')]}
          folders={folders}
          unfiledCount={1}
        />
      }
    >
      <div />
    </ChatConsoleLayout>,
  );
const picker = () => screen.queryByRole('button', { name: /^Carpeta:/ });
// The thread is what the address opens; the list stays mounted behind it.
const shown = () => screen.queryAllByRole('link', { hidden: true, name: /Contacto/ }).length;

describe('folders on a phone', () => {
  it('are one control, with no second row of chips', () => {
    list();
    expect(picker()!.textContent).toContain('Carpeta: Todas');
    expect(screen.queryByRole('group', { hidden: true, name: 'Carpetas' })).toBeNull();
    expect(document.querySelector('[draggable="true"].chat-folder-chip')).toBeNull();
  });

  it('opens a sheet with the folders and their counts, and filters by one', () => {
    list();
    fireEvent.click(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }));
    const sheet = screen.getByRole('dialog', { name: 'Carpetas' });
    expect(within(sheet).getByRole('button', { name: 'Sin carpeta · 1' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: `${FOLDER.label} · 1` }));
    expect(screen.queryByRole('dialog', { name: 'Carpetas' })).toBeNull();
    expect(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }).textContent).toContain(`Carpeta: ${FOLDER.label}`);
    expect(shown()).toBe(1);
  });

  it('lets who may create, rename, reorder and delete', async () => {
    fetchMock.mockImplementation(async () => reply({ body: { id: 'f9', key: 'ventas', label: 'Ventas', sortOrder: 90 } }));
    list();
    fireEvent.click(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }));
    const sheet = screen.getByRole('dialog', { name: 'Carpetas' });
    fireEvent.click(within(sheet).getByRole('button', { name: `Editar ${FOLDER.label}` }));
    expect(within(sheet).getByRole('textbox', { name: 'Nuevo nombre de carpeta' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Eliminar carpeta' })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Nueva carpeta' }));
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Nombre de la carpeta' }), { target: { value: 'Ventas' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Crear' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/setup/chat-folders', expect.objectContaining({ method: 'POST' })));
  });

  it.each([
    ['up', 'Subir Tercera', ['Primera', 'Tercera', 'Segunda']],
    ['down', 'Bajar Primera', ['Segunda', 'Primera', 'Tercera']],
  ])('moves a folder %s', async (_way, name, order) => {
    fetchMock.mockImplementation(async () => reply({ body: {} }));
    list(
      ['Primera', 'Segunda', 'Tercera'].map(
        (label, i) => ({ ...FOLDER, id: `f${i + 1}`, label, sortOrder: (i + 1) * 10 }) as ChatFolder,
      ),
    );
    fireEvent.click(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }));
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Editar / }).map((b) => b.getAttribute('aria-label')?.slice(7))).toEqual(order),
    );
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true);
  });

  it('only filters for who may not manage them', () => {
    grants = ['tool.chat-console-read:execute'];
    list();
    fireEvent.click(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }));
    expect(screen.queryByRole('button', { name: /Editar|Subir|Bajar|Nueva carpeta/ })).toBeNull();
  });

  it('are not there when there are none and the person may not create them', () => {
    grants = ['tool.chat-console-read:execute'];
    list([]);
    expect(screen.queryByRole('button', { hidden: true, name: /^Carpeta:/ })).toBeNull();
  });

  it('stay a row of chips on the computer', () => {
    setViewport(1600);
    setFrameWidth(1600);
    list();
    expect(screen.getByRole('group', { name: 'Carpetas' })).toBeTruthy();
    expect(picker()).toBeNull();
  });
});

describe('dates of the list', () => {
  it('says the day of an older conversation', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 7, 13, 18, 0));
    renderWithQuery(
      <ChatInboxSidebar conversations={[conversation('a', { lastMessageDate: new Date(Date.UTC(2026, 7, 8, 15, 0)).toISOString() } as Partial<Conversation>)]} />,
    );
    expect(document.querySelector('time')!.textContent).toBe('sáb');
  });
});
