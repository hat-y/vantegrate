// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import {
  clearPrefs,
  installLayoutStubs,
  setFrameWidth,
  setViewport,
} from '@/core/modules/chat/components/__tests__/consoleTestHarness';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
}));
const perms = vi.hoisted(() => ({
  state: { permissions: new Set<string>(), roleKey: null as string | null, loading: false, error: null as string | null },
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => perms.state,
}));

const { default: ChatInboxSidebar } = await import('@/core/modules/chat/components/ChatInboxSidebar');

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
});
afterEach(() => cleanup());

const mount = (state: Partial<typeof perms.state>) => {
  perms.state = { permissions: new Set(), roleKey: null, loading: false, error: null, ...state };
  renderWithQuery(<ChatInboxSidebar conversations={[]} folders={[]} />);
};
const newFolder = () => screen.queryByRole('button', { name: 'Nueva carpeta' });

describe('ChatInboxSidebar folder management (Rust folder admin needs setup:manage)', () => {
  it('shows "Nueva carpeta" with setup:manage and the folders grant, whatever the role key is', () => {
    mount({ permissions: new Set(['setup:manage', 'tool.chat-folders:execute']), roleKey: 'viewer' });
    expect(newFolder()).toBeTruthy();
  });

  it('hides it with setup:manage but without the folders grant', () => {
    mount({ permissions: new Set(['setup:manage']), roleKey: 'viewer' });
    expect(newFolder()).toBeNull();
  });

  it('hides it without setup:manage even for role_key admin', () => {
    mount({ permissions: new Set(['chat:read']), roleKey: 'admin' });
    expect(newFolder()).toBeNull();
  });

  it('hides it while /me is loading and when /me failed', () => {
    mount({ permissions: new Set(['setup:manage', 'tool.chat-folders:execute']), loading: true });
    expect(newFolder()).toBeNull();
    cleanup();
    mount({ error: 'HTTP 500' });
    expect(newFolder()).toBeNull();
  });
});
