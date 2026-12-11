// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatFolder, Conversation } from '@/core/modules/chat/lib/chatClient';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['tool.chat-console-send:execute', 'tool.chat-console-read:execute', 'tool.chat-console-take-control:execute', 'tool.chat-console-return-control:execute', 'customers:read']),
    roleKey: 'admin',
    loading: false,
    error: null,
  }),
}));

const { default: ChatInboxSidebar } = await import('@/core/modules/chat/components/ChatInboxSidebar');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');
const { default: MessageComposer } = await import('../MessageComposer');

const NOW = new Date().toISOString();
const conv = (id: string, over: Partial<Conversation>): Conversation => ({
  id,
  manyChatId: id,
  phoneNumber: null,
  subscriberId: null,
  displayName: `Contacto ${id}`,
  channel: 'whatsapp',
  isHumanInTheLoop: false,
  needsHumanIntervention: false,
  hadHumanIntervention: false,
  isClosed: false,
  closedAt: null,
  lastMessageDate: NOW,
  lastMessagePreview: `hola ${id}`,
  folderId: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const CONVS = [
  conv('c1', { needsHumanIntervention: true }),
  conv('c2', { isHumanInTheLoop: true }),
  conv('c3', { isClosed: true }),
];
const FOLDER: ChatFolder = {
  id: 'f1', key: 'reclamos', label: 'Reclamos', sortOrder: 10, archivedAt: null,
  conversationCount: 0, createdAt: NOW, updatedAt: NOW,
};

const fetchMock = vi.fn();
const ok = (body: unknown = {}) => ({ ok: true, status: 200, json: async () => body });
/** The thread also polls its messages: pick the call a flow made by URL. */
const callTo = (prefix: string) => fetchMock.mock.calls.find(([u]) => String(u).startsWith(prefix))!;

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  // jsdom has no Web Animations; the folder chip "received" flash calls animate().
  Element.prototype.animate = (() => ({ cancel() {} })) as unknown as Element['animate'];
  fetchMock.mockReset().mockResolvedValue(ok());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sidebar = () =>
  render(
    <ChatConsoleLayout userKey="u1" sidebar={<ChatInboxSidebar conversations={CONVS} folders={[FOLDER]} unfiledCount={3} />}>
      <div />
    </ChatConsoleLayout>,
  );
const rows = () => screen.getAllByRole('link').map((a) => a.textContent ?? '');

describe('views computed from the loaded conversations (no server counts)', () => {
  it('filters by view with local counts, including the assignment and unread views', () => {
    sidebar();
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Necesitan persona, 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Con el agente, 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Abiertas, 2' })).toBeTruthy();
    // None of these fixtures carries an assignee or an unread flag.
    expect(screen.getByRole('button', { name: 'Mías, 0' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sin asignar, 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'No leídas, 0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Necesitan persona, 1' }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Contacto c1');
    fireEvent.click(screen.getByRole('button', { name: 'Con el agente, 1' }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Contacto c1');
    fireEvent.click(screen.getByRole('button', { name: 'Abiertas, 2' }));
    expect(rows().join()).not.toContain('Contacto c3');
  });

  it('searches every loaded conversation regardless of the view', () => {
    sidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Necesitan persona, 1' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'c3' } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('Contacto c3');
    expect(screen.getByRole('status').textContent).toContain('1 resultado en todas');
  });

  it('renders dense rows with status icons', () => {
    sidebar();
    const first = screen.getByRole('link', { name: /Contacto c1/ });
    expect(first.getAttribute('aria-current')).toBe('true');
    expect(first.querySelector('[aria-label="Necesita una persona"]')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Contacto c2/ }).querySelector('[aria-label="Atiende una persona (HITL)"]')).toBeTruthy();
  });
});

describe('folders and drag and drop keep working', () => {
  it('files a dragged conversation into a folder through the BFF', async () => {
    sidebar();
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? '',
      setDragImage: () => {},
      effectAllowed: '',
      dropEffect: '',
    };
    const row = screen.getByRole('link', { name: /Contacto c1/ }).closest('[draggable]') as HTMLElement;
    fireEvent.dragStart(row, { dataTransfer });
    const chip = screen.getByRole('button', { name: /Reclamos/ });
    fireEvent.dragOver(chip, { dataTransfer });
    fireEvent.drop(chip, { dataTransfer });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/chat/folder/c1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ folderId: 'f1' });
  });
});

const body = (phoneNumber: string | null = null) => (
  <ChatConsoleLayout userKey="u1" sidebar={<div />}>
    <ChatConversationBody
      conversationId="c1"
      initialMessages={[]}
      isHumanInTheLoop={false}
      lastMessageDate={NOW}
      channel="whatsapp"
      contactTitle="Carolina"
      contactSubtitle={null}
      phoneNumber={phoneNumber}
      rating={null}
      needsHumanIntervention={false}
      isClosed={false}
    />
  </ChatConsoleLayout>
);

describe('thread actions keep their endpoints', () => {
  it('Tomar takes control through PUT /api/chat/hitl/:id and the banner appears', async () => {
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Tomar' }));
    await waitFor(() => expect(screen.getByTestId('hitl-thread-banner')).toBeTruthy());
    const [url, init] = callTo('/api/chat/hitl/');
    expect(url).toBe('/api/chat/hitl/c1');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ isHumanInTheLoop: true });
    expect(screen.getByRole('button', { name: 'Devolver' })).toBeTruthy();
  });

  it('closes the conversation through PATCH /api/chat/closed/:id', async () => {
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar la conversación' }));
    await waitFor(() => expect(callTo('/api/chat/closed/')).toBeTruthy());
    const [url, init] = callTo('/api/chat/closed/');
    expect(url).toBe('/api/chat/closed/c1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ isClosed: true });
    expect(screen.getByRole('button', { name: 'Reabrir la conversación' })).toBeTruthy();
    expect(screen.getByText('La conversación está cerrada. Reabrila para responder.')).toBeTruthy();
  });

  it('opens the customer record that matches the phone', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/chat/customer/')) {
        return Promise.resolve(ok({ id: 'cust-1', name: 'Carolina' }));
      }
      return Promise.resolve(ok({}));
    });
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver ficha del cliente' }));
    await waitFor(() => expect(open).toHaveBeenCalled());
    expect(open.mock.calls[0][0]).toBe('/sellium/customers/cust-1');
    expect(open.mock.calls[0][1]).toBe('_blank');
  });

  it('says so when the contact has no customer record', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/chat/customer/')) {
        return Promise.resolve({
          ok: false,
          status: 404,
          json: async () => ({ code: 'CUSTOMER_NOT_FOUND', message: 'no customer' }),
        });
      }
      return Promise.resolve(ok({}));
    });
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver ficha del cliente' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Este contacto no tiene una ficha de cliente.',
    );
  });

  it('blocks the contact through POST /api/chat/block/:id', async () => {
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Bloquear contacto' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bloquear' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url) === '/api/chat/block/c1' && init?.method === 'POST',
        ),
      ).toBe(true),
    );
    const [, init] = fetchMock.mock.calls.find(
      ([url, init]) => String(url) === '/api/chat/block/c1' && init?.method === 'POST',
    )!;
    expect(JSON.parse(init.body)).toEqual({});
  });

  it('links WhatsApp when the contact has a phone', () => {
    renderWithQuery(body('+54 9 341 555-0100'));
    const link = screen.getByRole('link', { name: 'Llamar por WhatsApp a Carolina' });
    expect(link.getAttribute('href')).toBe('https://wa.me/5493415550100');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('moves the conversation to a folder from the thread menu', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).startsWith('/api/chat/folders')) {
        return Promise.resolve(
          ok({
            folders: [{ id: 'f1', label: 'Reclamos', archivedAt: null }],
            unfiledCount: 0,
          }),
        );
      }
      return Promise.resolve(ok());
    });
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mover a carpeta' }));
    const folder = await screen.findByRole('menuitem', { name: 'Reclamos' });
    fireEvent.click(folder);
    await waitFor(() => expect(callTo('/api/chat/folder/')).toBeTruthy());
    const [url, init] = callTo('/api/chat/folder/');
    expect(url).toBe('/api/chat/folder/c1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ folderId: 'f1' });
  });

  it('rates from the header through POST /api/chat/rating/:id', async () => {
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Calificar 4 de 5' }));
    await waitFor(() => expect(callTo('/api/chat/rating/')).toBeTruthy());
    const [url, init] = callTo('/api/chat/rating/');
    expect(url).toBe('/api/chat/rating/c1');
    expect(JSON.parse(init.body)).toEqual({ rating: 4 });
  });

  it('summarizes inside the Resumen tab (no modal)', async () => {
    fetchMock.mockResolvedValue(ok({ summary: 'Reclama un pedido.', model: 'm', usage: { promptTokens: 1, completionTokens: 2 } }));
    renderWithQuery(body());
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Resumen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resumir con IA' }));
    await waitFor(() => expect(screen.getByTestId('summary-body').textContent).toBe('Reclama un pedido.'));
    expect(callTo('/api/chat/conversations/c1/summarize')[0]).toBe('/api/chat/conversations/c1/summarize');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('growing reply box', () => {
  function stubScrollHeight(px: number) {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get: () => px });
  }
  const composer = () => render(<MessageComposer conversationId="c1" isHumanInTheLoop lastMessageDate={NOW} />);

  it('follows its content up to a cap and then scrolls', () => {
    composer();
    const box = screen.getByLabelText('Mensaje') as HTMLTextAreaElement;
    stubScrollHeight(120);
    fireEvent.change(box, { target: { value: 'a\nb\nc\nd' } });
    expect(box.style.height).toBe('120px');
    stubScrollHeight(900);
    fireEvent.change(box, { target: { value: 'x\n'.repeat(40) } });
    expect(box.style.height).toBe('160px');
    expect(box.style.overflowY).toBe('auto');
  });

  it('sends with Enter through POST /api/chat/messages/:id and clears the box', async () => {
    composer();
    const box = screen.getByLabelText('Mensaje') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Hola' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(box.value).toBe(''));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/chat/messages/c1');
    expect(JSON.parse(init.body)).toEqual({ text: 'Hola' });
  });
});
