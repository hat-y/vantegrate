// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { toConsoleConversation } from '@/core/modules/chat/lib/consoleConversation';
import { conversationDto } from './chatApiFixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(), roleKey: 'admin', loading: false, error: null }),
}));

// A stable array: the sidebar re-syncs state when the prop identity changes.
const NO_FOLDERS: never[] = [];

const { default: ChatInboxSidebar } = await import('@/core/modules/chat/components/ChatInboxSidebar');

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  refresh.mockReset();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('core ChatInboxSidebar', () => {
  it('no longer polls router.refresh() on a timer (react-query polls the console)', () => {
    renderWithQuery(<ChatInboxSidebar conversations={[toConsoleConversation(conversationDto('c1'))]} folders={NO_FOLDERS} />);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('renders standalone without a folders prop and stays stable (no re-render loop)', () => {
    const rows = [toConsoleConversation(conversationDto('c1', { displayName: 'Ana Molina' }))];
    const view = renderWithQuery(<ChatInboxSidebar conversations={rows} />);
    expect(screen.getByText('Ana Molina')).toBeTruthy();
    view.rerender(<ChatInboxSidebar conversations={rows} />);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText('Ana Molina')).toBeTruthy();
  });

  it('standalone (no console data layer) it still searches the loaded rows and refreshes on demand', () => {
    const rows = [
      toConsoleConversation(conversationDto('c1', { displayName: 'Ana Molina' })),
      toConsoleConversation(conversationDto('c2', { displayName: 'Bruno Paz' })),
    ];
    renderWithQuery(<ChatInboxSidebar conversations={rows} folders={NO_FOLDERS} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar en todas las conversaciones' }), { target: { value: 'bruno' } });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refrescar lista' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
