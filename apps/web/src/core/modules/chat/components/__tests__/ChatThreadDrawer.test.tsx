// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/sellium/chat-console/c1',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(['tool.chat-console-read:execute', 'tool.chat-console-take-control:execute', 'tool.chat-console-transfer:execute', 'tool.chat-console-return-control:execute']), loading: false, error: null }),
}));

const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');
const { default: ChatConversationBody } = await import('../ChatConversationBody');

type Overrides = Partial<React.ComponentProps<typeof ChatConversationBody>>;

function thread(over: Overrides = {}) {
  return (
    <ChatConsoleLayout userKey="u1" sidebar={<div>lista</div>}>
      <ChatConversationBody
        conversationId="c1"
        initialMessages={[]}
        isHumanInTheLoop={false}
        lastMessageDate={new Date().toISOString()}
        channel="whatsapp"
        contactTitle="Carolina Benítez"
        contactSubtitle="+54 9 341 555-0142"
        rating={null}
        needsHumanIntervention={false}
        isClosed={false}
        {...over}
      />
    </ChatConsoleLayout>
  );
}

const fetchMock = vi.fn();

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  fetchMock.mockReset();
  refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Detalles lives in the ⋮ menu: the (i) button is gone (Salesforce has none). */
async function openDetails(): Promise<HTMLElement> {
  const more = screen.getByRole('button', { name: 'Más acciones' });
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Detalles' }));
  await screen.findByRole('tab', { name: 'Detalles' });
  return more;
}

const selectedTab = () =>
  screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('details drawer', () => {
  it('opens from ⋮ on Detalles, closes with Escape and returns focus; the (i) button is gone', async () => {
    renderWithQuery(thread());
    expect(screen.queryByTestId('chat-details-drawer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Detalles del contacto' })).toBeNull();
    const info = await openDetails();
    expect(selectedTab()).toBe('Detalles');
    expect(screen.getByTestId('chat-details-drawer').textContent).toContain('+54 9 341 555-0142');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Detalles' }));
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByTestId('chat-details-drawer')).toBeNull();
    expect(document.activeElement).toBe(info);
  });

  it('opens from the ⋮ menu on the chosen tab and the X returns focus to ⋮', async () => {
    renderWithQuery(thread());
    const more = screen.getByRole('button', { name: 'Más acciones' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Registro' }));
    await screen.findByRole('tab', { name: 'Registro' });
    expect(selectedTab()).toBe('Registro');
    expect(screen.getByTestId('chat-details-drawer').textContent).toContain('Sin registro de eventos');
    fireEvent.click(screen.getByRole('tab', { name: 'Multimedia' }));
    expect(screen.getByTestId('chat-details-drawer').textContent).toContain('Sin archivos');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar panel' }));
    expect(screen.queryByTestId('chat-details-drawer')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('moves between tabs with the arrow keys', async () => {
    renderWithQuery(thread());
    await openDetails();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Detalles' }), { key: 'ArrowRight' });
    expect(selectedTab()).toBe('Resumen');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Resumen' }), { key: 'ArrowLeft' });
    expect(selectedTab()).toBe('Detalles');
  });

  it('overlays the thread with a scrim on a laptop and a click on the scrim closes it', async () => {
    setViewport(1366);
    setFrameWidth(1366);
    renderWithQuery(thread());
    await openDetails();
    fireEvent.click(screen.getByTestId('chat-drawer-scrim'));
    expect(screen.queryByTestId('chat-details-drawer')).toBeNull();
  });

  it('on phone ⋮ offers Detalles and the back link is there', async () => {
    setViewport(390);
    setFrameWidth(390);
    renderWithQuery(thread());
    expect(screen.queryByRole('button', { name: 'Detalles del contacto' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Volver a las conversaciones' }).getAttribute('href')).toBe('/sellium/chat-console');
    fireEvent.click(screen.getByRole('button', { name: 'Más acciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Detalles' }));
    await screen.findByRole('tab', { name: 'Detalles' });
    expect(selectedTab()).toBe('Detalles');
  });
});
