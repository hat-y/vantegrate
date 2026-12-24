// @vitest-environment jsdom
// sellium-records T15: who only reads the console is offered nothing the server refuses
// (backend/tests/fixtures/sellium_arconte_routes.txt, «Chat console»).

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import type { ChatFolder, Conversation } from '@/core/modules/chat/lib/chatClient';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { FOLDER, NOW, reply } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
let grants: string[] = [];
let loading = false;
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(loading ? [] : grants), roleKey: null, loading, error: null }),
}));

const { default: ChatInboxSidebar } = await import('../ChatInboxSidebar');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');
const { default: ConversationRating } = await import('../ConversationRating');
const { default: SummarizeButton } = await import('../SummarizeButton');
const { default: MessageComposer } = await import('../MessageComposer');

const READ = 'tool.chat-console-read:execute';
const SEND = 'tool.chat-console-send:execute';

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  grants = [READ];
  loading = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/chat/folders' ? reply({ body: { folders: [FOLDER] } }) : reply({ status: 404, body: {} }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const thread = (over: Partial<React.ComponentProps<typeof ChatConversationBody>> = {}) =>
  renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<div />}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop={false}
        lastMessageDate={NOW}
        channel="Whatsapp"
        contactTitle="Carolina"
        contactSubtitle="+54 9 34 1555-0142"
        rating={null}
        needsHumanIntervention
        isClosed={false}
        {...over}
      />
    </ChatConsoleLayout>,
  );

describe('who only reads the console', () => {
  it('has no button that changes the conversation, in the header or in its menu', () => {
    thread();
    for (const name of ['Tomar', 'Asignar', 'Renombrar el contacto', 'Enviar mensaje']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    expect([...screen.getByRole('menu').querySelectorAll('[role^="menuitem"]')].map((i) => i.textContent)).toEqual([
      'Resumen',
      'Multimedia',
      'Detalles',
      'Registro',
    ]);
    expect(screen.queryByText('Archivar en')).toBeNull();
  });

  it('is not told how long it can still answer', () => {
    const replyWindow = { open: true, closesAt: new Date(Date.now() + 3_600_000).toISOString() };
    thread({ replyWindow });
    expect(screen.queryByTestId('reply-window-strip')).toBeNull();
    cleanup();
    grants = [READ, SEND];
    thread({ replyWindow });
    expect(screen.getByTestId('reply-window-strip').textContent).toContain('Podés responder durante');
  });

  it('cannot drag a conversation into a folder', () => {
    const conv = { id: 'c1', displayName: 'Contacto c1', channel: 'whatsapp', lastMessageDate: NOW, createdAt: NOW, updatedAt: NOW, folderId: null } as unknown as Conversation;
    const draggable = () => screen.getByRole('link', { name: /Contacto c1/ }).closest('[draggable="true"]');
    const sidebar = () =>
      renderWithQuery(
        <ChatConsoleLayout userKey="u1" sidebar={<ChatInboxSidebar conversations={[conv]} folders={[FOLDER as ChatFolder]} unfiledCount={1} />}>
          <div />
        </ChatConsoleLayout>,
      );
    sidebar();
    expect(draggable()).toBeNull();
    cleanup();
    grants = [READ, SEND];
    sidebar();
    expect(draggable()).not.toBeNull();
  });

  it('reads the rating without stars to press', () => {
    renderWithQuery(<ConversationRating conversationId="c1" initialRating={4} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Calificación 4 de 5')).toBeTruthy();
  });

  it('is not told the 24 h window stops them from taking control', () => {
    renderWithQuery(<MessageComposer conversationId="c1" isHumanInTheLoop={false} lastMessageDate="2020-01-01T00:00:00Z" />);
    expect(screen.getByText('Solo lectura: no podés enviar mensajes en esta conversación.')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('while the permissions load', () => {
  it('«Resumir con IA» is not shown and then taken away', () => {
    loading = true;
    renderWithQuery(<SummarizeButton conversationId="c1" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
