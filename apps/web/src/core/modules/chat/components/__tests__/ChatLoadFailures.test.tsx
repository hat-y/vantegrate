// @vitest-environment jsdom
// A console that could not load says so; it is never an empty inbox.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { NOW, problem, reply } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const perms = vi.hoisted(() => ({ error: null as string | null, permissions: new Set<string>() }));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ ...perms, roleKey: 'admin', loading: false }),
}));

const { default: ChatConsoleInbox } = await import('../ChatConsoleInbox');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: MessageComposer } = await import('../MessageComposer');
const { default: ChatInboxEmptyPane } = await import('../../pages/ChatInboxEmptyPane');

const fetchMock = vi.fn();
beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  perms.error = null;
  perms.permissions = new Set();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('console list', () => {
  it('a failed load shows Reintentar instead of zero conversations', async () => {
    fetchMock.mockImplementation(async () => problem(500, 'INTERNAL_ERROR', 'boom'));
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<ChatConsoleInbox />}>
        <div />
      </ChatConsoleLayout>,
    );
    const retry = await screen.findByRole('button', { name: 'Reintentar' }, { timeout: 5000 });
    expect(screen.queryByText('No hay conversaciones.')).toBeNull();
    expect(screen.queryByText(/^0 conversaciones/)).toBeNull();
    const before = fetchMock.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
  });
});

describe('empty pane', () => {
  it('shows the failure and Reintentar, never «Aún no hay» or the raw error', () => {
    renderWithQuery(<ChatInboxEmptyPane error={'chat backend devolvió 500: {"code":"X"}'} />);
    expect(screen.getByRole('alert').textContent).toContain('No se pudieron cargar las conversaciones.');
    expect(screen.getByRole('alert').textContent).not.toContain('500');
    expect(screen.queryByText(/Aún no hay/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe('composer when permissions could not be read', () => {
  it('does not claim a lack of permission', () => {
    perms.error = 'No se pudieron cargar tus permisos.';
    renderWithQuery(<MessageComposer conversationId="c1" isHumanInTheLoop lastMessageDate={NOW} />);
    expect(screen.getByText(/No se pudieron cargar tus permisos/)).toBeTruthy();
  });

  it('a server failure while sending keeps the text and shows Spanish only', async () => {
    perms.permissions = new Set(['tool.chat-console-send:execute']);
    fetchMock.mockImplementation(async () => reply({ status: 500, body: { message: 'n8n returned HTTP 500' } }));
    renderWithQuery(<MessageComposer conversationId="c1" isHumanInTheLoop lastMessageDate={NOW} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Hola' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo enviar el mensaje. Intentá de nuevo.');
    expect(box.value).toBe('Hola');
  });
});
