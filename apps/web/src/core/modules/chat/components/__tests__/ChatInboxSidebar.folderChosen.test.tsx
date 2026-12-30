// @vitest-environment jsdom
/** The chosen folder is said, not only painted (bravik-context-and-counts S8). */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import type { ChatFolder } from '@/core/modules/chat/lib/chatClient';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { FOLDER } from './chatApiFixtures';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set<string>(), roleKey: null, loading: false, error: null }),
}));

const { default: ChatInboxSidebar } = await import('../ChatInboxSidebar');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
});
afterEach(() => cleanup());

const mount = (width: number) => {
  setViewport(width);
  setFrameWidth(width);
  // The layout is what tells the list it is on a phone.
  renderWithQuery(
    <ChatConsoleLayout userKey="u1" sidebar={<ChatInboxSidebar conversations={[]} folders={[FOLDER as ChatFolder]} />}>
      <div />
    </ChatConsoleLayout>,
  );
};

describe('the chosen folder is announced', () => {
  it('on the desktop chips, one pressed at a time', () => {
    mount(1600);
    const group = screen.getByRole('group', { name: 'Carpetas' });
    const names = ['Todas', 'Sin carpeta', FOLDER.label];
    const chips = () => names.map((n) => within(group).getByRole('button', { name: new RegExp(`^${n}`) }));
    const pressed = () => chips().map((c) => c.getAttribute('aria-pressed'));
    expect(pressed()).toEqual(['true', 'false', 'false']);
    fireEvent.click(chips()[1]!);
    expect(pressed()).toEqual(['false', 'true', 'false']);
    fireEvent.click(chips()[2]!);
    expect(pressed()).toEqual(['false', 'false', 'true']);
  });

  it('in the phone sheet', () => {
    mount(390);
    const open = () => {
      fireEvent.click(screen.getByRole('button', { hidden: true, name: /^Carpeta:/ }));
      return within(screen.getByRole('dialog', { name: 'Carpetas' }));
    };
    const pressed = (sheet: ReturnType<typeof open>) =>
      sheet.getAllByRole('button', { pressed: true }).map((b) => b.textContent);
    let sheet = open();
    expect(pressed(sheet)).toEqual(['Todas']);
    fireEvent.click(sheet.getByRole('button', { name: new RegExp(`^${FOLDER.label}`) }));
    sheet = open();
    expect(pressed(sheet)).toEqual([expect.stringMatching(new RegExp(`^${FOLDER.label}`))]);
  });
});
