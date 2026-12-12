// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { clearPrefs, installLayoutStubs, setFrameWidth, setViewport } from './consoleTestHarness';
import { conversationDto } from './chatApiFixtures';
import { toConsoleConversation } from '@/core/modules/chat/lib/consoleConversation';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({ permissions: new Set(['tool.chat-console-read:execute']), roleKey: 'admin', loading: false, error: null }),
}));

const { default: ChatInboxSidebar } = await import('@/core/modules/chat/components/ChatInboxSidebar');
const { default: ChatConsoleLayout } = await import('../ChatConsoleLayout');

const SESSION = '5493415550142';

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('list rows', () => {
  it('a web chat without a name reads "Visitante web", never its session id; WhatsApp keeps the phone', () => {
    const rows = [
      toConsoleConversation(conversationDto('web1', { channel: 'Web', displayName: undefined, sessionKey: SESSION, phoneNumber: SESSION })),
      toConsoleConversation(conversationDto('wa1', { channel: 'Whatsapp', displayName: undefined, sessionKey: SESSION, phoneNumber: SESSION })),
    ];
    renderWithQuery(
      <ChatConsoleLayout userKey="u1" sidebar={<ChatInboxSidebar conversations={rows} folders={[]} unfiledCount={2} />}>
        <div />
      </ChatConsoleLayout>,
    );
    const texts = screen.getAllByRole('link').map((a) => a.textContent ?? '');
    expect(texts[0]).toContain('Visitante web');
    expect(texts[0]).not.toMatch(/\d{7,}|\+54/);
    expect(texts[1]).toContain('+54 9 34 1555-0142');
  });
});
