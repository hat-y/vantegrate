// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['setup:manage', 'tool.chat-folders:execute']),
    roleKey: 'viewer',
    loading: false,
    error: null,
  }),
}));

const NO_FOLDERS: never[] = [];
const { default: ChatInboxSidebar } = await import('@/core/modules/chat/components/ChatInboxSidebar');

function problem(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  installLayoutStubs();
  clearPrefs();
  setViewport(1600);
  setFrameWidth(1600);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function createFolderWith(reply: Response) {
  vi.stubGlobal('fetch', vi.fn(async () => reply));
  renderWithQuery(<ChatInboxSidebar conversations={[]} folders={NO_FOLDERS} />);
  fireEvent.click(screen.getByRole('button', { name: 'Nueva carpeta' }));
  fireEvent.change(screen.getByPlaceholderText('Nombre de la carpeta'), {
    target: { value: 'Ventas' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
}

describe('ChatInboxSidebar folder errors (Rust problem body)', () => {
  it('shows a fixed sentence, not the problem detail or the error title', async () => {
    await createFolderWith(
      problem(409, {
        error: 'DUPLICATE_FOLDER_KEY',
        message: 'duplicate key value violates unique constraint users_email',
      }),
    );
    await waitFor(() => expect(screen.getByText('No se pudo crear la carpeta.')).toBeTruthy());
    expect(screen.queryByText('DUPLICATE_FOLDER_KEY')).toBeNull();
    expect(screen.queryByText(/users_email/)).toBeNull();
  });

  it('does not show the error title when the body has no message', async () => {
    await createFolderWith(problem(400, { error: 'SELECT email FROM users' }));
    await waitFor(() => expect(screen.getByText('No se pudo crear la carpeta.')).toBeTruthy());
    expect(screen.queryByText(/SELECT/)).toBeNull();
  });

  it('does not show the status body when the answer is not JSON', async () => {
    await createFolderWith(new Response('boom secret', { status: 502 }));
    await waitFor(() => expect(screen.getByText('No se pudo crear la carpeta.')).toBeTruthy());
    expect(screen.queryByText(/boom secret/)).toBeNull();
    expect(screen.queryByText('Error 502')).toBeNull();
  });
});
