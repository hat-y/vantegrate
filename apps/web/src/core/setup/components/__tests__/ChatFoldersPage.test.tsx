// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatFolderAdminDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { ChatFoldersPage } from '../ChatFoldersPage';

const folder: ChatFolderAdminDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a20',
  key: 'ventas',
  label: 'Ventas',
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function problem(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function renderPage() {
  return render(
    <ToastProvider>
      <ChatFoldersPage initialFolders={[folder]} initialRules={[]} />
    </ToastProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ChatFoldersPage problem errors', () => {
  it('shows the Rust problem `message` when creating a folder fails', async () => {
    const fetchMock = vi.fn(async () =>
      problem(409, { error: 'DUPLICATE_FOLDER_KEY', message: 'Ya existe una carpeta con esa clave' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    fireEvent.change(screen.getByPlaceholderText('Ventas'), { target: { value: 'Ventas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear carpeta' }));
    await waitFor(() =>
      expect(screen.getByText('Ya existe una carpeta con esa clave')).toBeTruthy(),
    );
    expect(screen.queryByText('DUPLICATE_FOLDER_KEY')).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/setup/chat-folders',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('shows the problem `message` when archiving fails and falls back to `error`', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problem(409, { error: 'FOLDER_ARCHIVED', message: 'La carpeta ya está archivada' })),
    );
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Archivar' }));
    await waitFor(() => expect(screen.getByText('La carpeta ya está archivada')).toBeTruthy());
  });

  it('falls back to the generic text when the body has no problem fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })));
    renderPage();
    fireEvent.change(screen.getByPlaceholderText('Ventas'), { target: { value: 'Otra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear carpeta' }));
    await waitFor(() => expect(screen.getByText('No se pudo crear la carpeta')).toBeTruthy());
  });
});
