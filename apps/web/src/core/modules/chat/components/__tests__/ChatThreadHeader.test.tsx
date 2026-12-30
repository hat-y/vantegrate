// @vitest-environment jsdom

/**
 * The two-row header of the thread (Salesforce compact parity), through the
 * thread body: identity row, ⋮ menu, status strip, reply-window strip and the
 * composer lock. Only the network is faked.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ChatAiState } from '@vantegrate/api-types';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { FOLDER, NOW, OPERATORS, conversationDto, problem, reply, type Reply } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

const ALL_TOOLS = [
  'tool.chat-console-read:execute',
  'tool.chat-console-send:execute',
  'tool.chat-console-take-control:execute',
  'tool.chat-console-return-control:execute',
  'tool.chat-console-transfer:execute',
  'tool.chat-console-close:execute',
  'tool.chat-console-dismiss:execute',
];
let grants: string[] = ALL_TOOLS;
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(grants), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

const BRUNO = OPERATORS.operators[1];
const fetchMock = vi.fn();
let routes: Record<string, Reply>;

function backend(url: string) {
  if (url === '/api/chat/operators') return reply({ body: OPERATORS });
  if (url === '/api/chat/folders') return reply({ body: { folders: [FOLDER] } });
  if (routes[url]) return reply(routes[url]);
  return reply({ status: 404, body: {} });
}
const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => u === url);

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  refresh.mockReset();
  grants = ALL_TOOLS;
  routes = {};
  fetchMock.mockReset().mockImplementation(async (url: string) => backend(url));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function thread(over: Partial<React.ComponentProps<typeof ChatConversationBody>> = {}) {
  return renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop={false}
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
}

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
const menuItems = () =>
  [...screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')].map((i) => i.textContent);

describe('identity row', () => {
  it('shows name, "canal · teléfono", the line badge and the segment', () => {
    thread({ channelLine: { id: 'l1', label: 'Ventas' }, segment: 'VIP' });
    expect(screen.getByRole('heading', { name: 'Carolina Benítez' })).toBeTruthy();
    expect(screen.getByTestId('thread-subtitle').textContent).toBe('WhatsApp · +54 9 34 1555-0142');
    expect(screen.getByTestId('line-badge').textContent).toBe('Ventas');
    expect(screen.getByTestId('segment-chip').textContent).toBe('VIP');
    expect(screen.getByTestId('thread-avatar').textContent).toContain('CB');
  });

  it('has no line badge, no segment and no phone when there is none', () => {
    thread({ channel: 'Web', contactTitle: 'Visitante web', contactSubtitle: null });
    expect(screen.queryByTestId('line-badge')).toBeNull();
    expect(screen.queryByTestId('segment-chip')).toBeNull();
    expect(screen.getByTestId('thread-subtitle').textContent).toBe('Web chat');
  });

  it('draws the dot live, and closed once the conversation is closed', () => {
    const view = thread();
    expect(screen.getByTestId('status-dot').getAttribute('data-state')).toBe('live');
    view.unmount();
    thread({ isClosed: true });
    expect(screen.getByTestId('status-dot').getAttribute('data-state')).toBe('closed');
  });

  it('puts the assignee in a button that opens the assign flow', async () => {
    thread({ assignedUserId: BRUNO.id, assignedUserName: BRUNO.name });
    const button = screen.getByTestId('assignee-button');
    expect(button.textContent).toBe('BPBruno Paz');
    fireEvent.click(button);
    expect(await screen.findByRole('dialog', { name: 'Asignar conversación' })).toBeTruthy();
  });

  it('offers Llamar only when calls are enabled', () => {
    const view = thread();
    expect(screen.queryByRole('link', { name: 'Llamar' })).toBeNull();
    view.unmount();
    thread({ callsEnabled: true });
    expect(screen.getByRole('link', { name: 'Llamar' }).getAttribute('href')).toBe('tel:+5493415550142');
  });

  it('keeps Tomar and drops the old "Con el agente" chip and the "+N" overflow', () => {
    thread({ needsHumanIntervention: true });
    expect(screen.getByRole('button', { name: 'Tomar' })).toBeTruthy();
    expect(screen.queryByText('Con el agente')).toBeNull();
    expect(screen.queryByText(/^\+\d$/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Detalles del contacto' })).toBeNull();
  });
});

describe('rename', () => {
  it('edits the name inline and PATCHes display-name, then shows the new name', async () => {
    routes['/api/chat/display-name/c1'] = { body: { id: 'c1', displayName: 'Caro B.' } };
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar el contacto' }));
    const input = screen.getByRole('textbox', { name: 'Nombre del contacto' }) as HTMLInputElement;
    expect(input.value).toBe('Carolina Benítez');
    fireEvent.change(input, { target: { value: '  Caro B.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Caro B.' })).toBeTruthy());
    const [, init] = calls('/api/chat/display-name/c1')[0];
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ displayName: 'Caro B.' });
    expect(screen.queryByRole('textbox', { name: 'Nombre del contacto' })).toBeNull();
  });

  it('cancels with Escape without calling the backend, and starts empty for "Visitante web"', () => {
    thread({ channel: 'Web', contactTitle: 'Visitante web', contactSubtitle: null });
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar el contacto' }));
    const input = screen.getByRole('textbox', { name: 'Nombre del contacto' }) as HTMLInputElement;
    expect(input.value).toBe('');
    expect((screen.getByRole('button', { name: 'Guardar nombre' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Visitante web' })).toBeTruthy();
    expect(calls('/api/chat/display-name/c1')).toHaveLength(0);
  });

  it('says in Spanish why the name was refused and keeps the old one', async () => {
    routes['/api/chat/display-name/c1'] = problem(400, 'VALIDATION', 'bad');
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Renombrar el contacto' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Nombre del contacto' }), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    expect((await screen.findByRole('alert')).textContent).toBe('El nombre no es válido: usá entre 1 y 200 caracteres.');
    expect(screen.getByRole('textbox', { name: 'Nombre del contacto' })).toBeTruthy();
  });

  it('has no pencil without the send permission', () => {
    grants = ['tool.chat-console-read:execute'];
    thread();
    expect(screen.queryByRole('button', { name: 'Renombrar el contacto' })).toBeNull();
  });
});

describe('Refrescar', () => {
  it('refetches the thread', async () => {
    thread();
    fireEvent.click(screen.getByRole('button', { name: 'Refrescar la conversación' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/chat/conversations/c1/messages'))).toBe(
        true,
      ),
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('⋮ menu', () => {
  it('lists the Salesforce items in order for an open conversation that needs a person', async () => {
    thread({ needsHumanIntervention: true });
    openMenu();
    await screen.findByRole('menuitemradio', { name: 'Reclamos' });
    expect(menuItems()).toEqual([
      'Resumen',
      'Descartar',
      'Bloquear contacto',
      'Multimedia',
      'Detalles',
      'Registro',
      'Reclamos',
      'Cerrar',
    ]);
    expect(screen.getByText('Archivar en')).toBeTruthy();
  });

  it('hides Descartar when nothing needs a person, and Ver registro without a linked record', async () => {
    thread();
    openMenu();
    await screen.findByRole('menuitemradio', { name: 'Reclamos' });
    expect(screen.queryByRole('menuitem', { name: 'Descartar' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Ver registro' })).toBeNull();
  });

  it('shows Ver registro as a link when the conversation has a customer record', () => {
    grants = [...ALL_TOOLS, 'customers:read'];
    thread({ relatedRecord: { objectApiName: 'Customer', id: 'cu1', name: 'Carolina' } });
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Ver registro' }).getAttribute('href')).toBe('/sellium/customers/cu1');
  });

  it('does not offer Ver registro to someone who cannot read customers', () => {
    grants = ['tool.chat-console-read:execute'];
    thread({ relatedRecord: { objectApiName: 'Customer', id: 'cu1', name: 'Carolina' } });
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Ver registro' })).toBeNull();
  });

  it('hides Cerrar and Descartar without their tools', () => {
    grants = ['tool.chat-console-read:execute'];
    thread({ needsHumanIntervention: true });
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Cerrar' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Descartar' })).toBeNull();
  });

  it('Cerrar POSTs close, the header turns Cerrada and the menu offers Reabrir', async () => {
    routes['/api/chat/conversations/c1/close'] = { body: conversationDto('c1', { isClosed: true }) };
    thread();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar' }));
    await waitFor(() => expect(screen.getByTestId('status-dot').getAttribute('data-state')).toBe('closed'));
    expect(calls('/api/chat/conversations/c1/close')[0][1].method).toBe('POST');
    expect(screen.getByText('Cerrada')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Reabrir' })).toBeTruthy();
  });

  it('Reabrir POSTs reopen and the header goes back to live', async () => {
    routes['/api/chat/conversations/c1/reopen'] = { body: conversationDto('c1', { isClosed: false }) };
    thread({ isClosed: true });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reabrir' }));
    await waitFor(() => expect(screen.getByTestId('status-dot').getAttribute('data-state')).toBe('live'));
    expect(calls('/api/chat/conversations/c1/reopen')).toHaveLength(1);
    expect(screen.queryByText('Cerrada')).toBeNull();
  });

  it('Descartar POSTs discard and clears "Necesita persona" and the reason', async () => {
    routes['/api/chat/conversations/c1/discard'] = {
      body: conversationDto('c1', { needsHumanIntervention: false, aiState: ChatAiState.Bot }),
    };
    thread({ needsHumanIntervention: true, escalationReason: 'Pidió hablar con una persona', aiState: ChatAiState.Paused });
    expect(screen.getByText('Necesita persona')).toBeTruthy();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Descartar' }));
    await waitFor(() => expect(screen.queryByText('Necesita persona')).toBeNull());
    expect(calls('/api/chat/conversations/c1/discard')[0][1].method).toBe('POST');
    expect(screen.queryByTestId('escalation-reason')).toBeNull();
    expect(screen.getByTestId('ai-state').textContent).toBe('Con el bot');
  });

  it('keeps the header and says why when the backend refuses to close (409)', async () => {
    routes['/api/chat/conversations/c1/close'] = problem(409, 'CONVERSATION_ALREADY_CLOSED', 'closed');
    thread();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cerrar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('La conversación ya está cerrada.');
    expect(screen.getByTestId('status-dot').getAttribute('data-state')).toBe('live');
  });

  it('Archivar en files the conversation with PATCH folder and marks the current folder', async () => {
    routes[`/api/chat/folder/c1`] = { body: { id: 'c1', folderId: FOLDER.id } };
    thread();
    openMenu();
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Reclamos' }));
    await waitFor(() => expect(calls('/api/chat/folder/c1')).toHaveLength(1));
    expect(JSON.parse(calls('/api/chat/folder/c1')[0][1].body)).toEqual({ folderId: FOLDER.id });
  });

  it('marks the folder the conversation is in and offers "Sin carpeta"', async () => {
    thread({ folderId: FOLDER.id });
    openMenu();
    const current = await screen.findByRole('menuitemradio', { name: 'Reclamos' });
    expect(current.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Sin carpeta' }));
    await waitFor(() => expect(calls('/api/chat/folder/c1')).toHaveLength(1));
    expect(JSON.parse(calls('/api/chat/folder/c1')[0][1].body)).toEqual({ folderId: null });
  });
});

describe('status strip', () => {
  it('says who answers: bot, a person, paused', () => {
    const view = thread({ aiState: ChatAiState.Bot });
    expect(screen.getByTestId('ai-state').textContent).toBe('Con el bot');
    view.unmount();
    const human = thread({ aiState: ChatAiState.Human, isHumanInTheLoop: true });
    expect(screen.getByTestId('ai-state').textContent).toBe('Con una persona');
    human.unmount();
    thread({ aiState: ChatAiState.Paused, needsHumanIntervention: true });
    expect(screen.getByTestId('ai-state').textContent).toBe('Pausado');
    expect(screen.getByText('Necesita persona')).toBeTruthy();
  });

  it('shows "Tenés el control" only to the user who holds it', async () => {
    const view = thread({ isHumanInTheLoop: true, assignedUserId: BRUNO.id, assignedUserName: BRUNO.name });
    expect(await screen.findByText('Tenés el control')).toBeTruthy();
    view.unmount();
    thread({ isHumanInTheLoop: true, assignedUserId: OPERATORS.operators[0].id, assignedUserName: 'Ana Molina' });
    await waitFor(() => expect(calls('/api/chat/operators').length).toBeGreaterThan(1));
    expect(screen.queryByText('Tenés el control')).toBeNull();
  });

  it('shows the rating stars with average and count, and the escalation reason', () => {
    thread({ ratingStats: { average: 4.3, count: 7 }, escalationReason: 'Quiere cambiar el pedido' });
    const stars = screen.getByTestId('rating-stars');
    expect(stars.getAttribute('aria-label')).toBe('Calificación 4,3 de 5 (7)');
    expect(stars.querySelectorAll('[data-filled="true"]')).toHaveLength(4);
    expect(stars.textContent).toBe('(7)');
    expect(screen.getByTestId('escalation-reason').textContent).toBe('Motivo: Quiere cambiar el pedido');
  });

  it('shows neither stars nor reason without data', () => {
    thread();
    expect(screen.queryByTestId('rating-stars')).toBeNull();
    expect(screen.queryByTestId('escalation-reason')).toBeNull();
  });
});

describe('reply window (WhatsApp, 24 h)', () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const hours = (h: number, m = 0) => (h * 60 + m) * 60_000;

  it('has no strip for a channel without a window and leaves the composer as it was', () => {
    thread({ isHumanInTheLoop: true });
    expect(screen.queryByTestId('reply-window-strip')).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Mensaje' }) as HTMLTextAreaElement).disabled).toBe(false);
  });

  it('counts down every minute and locks the composer when it runs out', () => {
    // Only the minute clock. Faking every timer and then jumping two hours
    // walks react-query's own retries and never returns.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    thread({ isHumanInTheLoop: true, replyWindow: { closesAt: at(hours(2, 3) - 1_000), open: true } });
    expect(screen.getByTestId('reply-window-strip').textContent).toBe('Podés responder durante 02:02');
    const box = screen.getByRole('textbox', { name: 'Mensaje' }) as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);

    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId('reply-window-strip').textContent).toBe('Podés responder durante 02:01');

    act(() => {
      vi.setSystemTime(Date.now() + hours(2, 2));
      vi.advanceTimersByTime(60_000);
    });
    // Closed, the sentence takes the place of the composer, once.
    expect(screen.getAllByText('La ventana de respuesta se cerró. El contacto tiene que escribir primero.')).toHaveLength(1);
    expect(screen.queryByTestId('reply-window-strip')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Mensaje' })).toBeNull();
  });

  it('turns into a warning in the last hour', () => {
    thread({ isHumanInTheLoop: true, replyWindow: { closesAt: at(hours(0, 45)), open: true } });
    expect(screen.getByTestId('reply-window-strip').className).toContain('text-status-warning');
  });

  it('shows the closed message in place of the composer when the contact never wrote', () => {
    thread({ isHumanInTheLoop: true, replyWindow: { open: false } });
    expect(screen.getByTestId('composer-notice').textContent).toContain('La ventana de respuesta se cerró.');
    expect(screen.queryByRole('textbox', { name: 'Mensaje' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enviar mensaje' })).toBeNull();
  });

  it('keeps the take-control lock when the window is open but nobody has the control', () => {
    thread({ isHumanInTheLoop: false, replyWindow: { closesAt: at(hours(5)), open: true } });
    expect(screen.queryByRole('textbox', { name: 'Mensaje' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enviar mensaje' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tomar el control' })).toBeTruthy();
  });
});
