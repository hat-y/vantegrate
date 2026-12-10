// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  clearPrefs,
  installLayoutStubs,
  setFrameWidth,
  setViewport,
} from '@/core/modules/chat/components/__tests__/consoleTestHarness';

vi.mock('next/navigation', () => ({
  usePathname: () => '/sellium/chat-console',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => ({
    permissions: new Set(['setup:manage']),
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
  render(<ChatInboxSidebar conversations={[]} folders={NO_FOLDERS} />);
  fireEvent.click(screen.getByRole('button', { name: 'Nueva carpeta' }));
  fireEvent.change(screen.getByPlaceholderText('Nombre de la carpeta'), {
    target: { value: 'Ventas' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
}

describe('ChatInboxSidebar folder errors (Rust problem body)', () => {
  it('shows the problem `message` (detail), not the `error` title', async () => {
    await createFolderWith(
      problem(409, { error: 'DUPLICATE_FOLDER_KEY', message: 'Ya existe una carpeta con esa clave' }),
    );
    await waitFor(() =>
      expect(screen.getByText('Ya existe una carpeta con esa clave')).toBeTruthy(),
    );
    expect(screen.queryByText('DUPLICATE_FOLDER_KEY')).toBeNull();
  });

  it('falls back to `error` when there is no `message`', async () => {
    await createFolderWith(problem(400, { error: 'Nombre inválido' }));
    await waitFor(() => expect(screen.getByText('Nombre inválido')).toBeTruthy());
  });

  it('falls back to the status when the body is not JSON', async () => {
    await createFolderWith(new Response('boom', { status: 502 }));
    await waitFor(() => expect(screen.getByText('Error 502')).toBeTruthy());
  });
});
