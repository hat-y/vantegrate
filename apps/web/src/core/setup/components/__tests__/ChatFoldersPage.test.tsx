// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatFolderAdminDto, ChatFolderRuleDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { ChatFoldersPage } from '../ChatFoldersPage';

const useEffectivePermissions = vi.fn();
vi.mock('@/core/auth/useEffectivePermissions', () => ({
  useEffectivePermissions: () => useEffectivePermissions(),
}));

function holds(...permissions: string[]) {
  useEffectivePermissions.mockReturnValue({ permissions: new Set(permissions), loading: false, error: null });
}

const folder: ChatFolderAdminDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a20',
  key: 'ventas',
  label: 'Ventas',
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const rule: ChatFolderRuleDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a30',
  name: 'WhatsApp → Ventas',
  folderId: folder.id,
  priority: 5,
  enabled: true,
  matchChannel: 'Whatsapp',
  matchNeedsHuman: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as ChatFolderRuleDto;

function problem(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function renderPage(rules: ChatFolderRuleDto[] = []) {
  return render(
    <ToastProvider>
      <ChatFoldersPage initialFolders={[folder]} initialRules={rules} />
    </ToastProvider>,
  );
}

beforeEach(() => holds('setup:manage', 'tool.chat-folders:execute'));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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
    fireEvent.click(screen.getByRole('button', { name: 'Archivar carpeta Ventas' }));
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, archivar' }));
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

describe('ChatFoldersPage layout and destructive actions', () => {
  it('has one h1 and says that new conversations are sorted by these rules, top to bottom', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Carpetas y reglas');
    expect(
      screen.getByText(/Las conversaciones nuevas se acomodan solas según estas reglas, de arriba hacia abajo\./),
    ).toBeTruthy();
    expect(screen.getByText(/la consola de chat, que es una sola: Sellium y Arconte muestran la misma/)).toBeTruthy();
  });

  it('summarises, under each folder, the rules that send chats to it in plain words', () => {
    renderPage([rule]);
    const row = screen.getByRole('listitem', { name: 'Carpeta Ventas' });
    expect(within(row).getByText('Cuando viene por WhatsApp y pide una persona.')).toBeTruthy();
    expect(screen.queryByText(/canal=/)).toBeNull();
    expect(screen.queryByText(/HITL/)).toBeNull();
  });

  it('says a folder without rules only gets what is moved by hand', () => {
    renderPage();
    const row = screen.getByRole('listitem', { name: 'Carpeta Ventas' });
    expect(
      within(row).getByText('Sin reglas: solo entran las conversaciones que se mueven a mano.'),
    ).toBeTruthy();
  });

  it('asks before archiving, sends nothing on «Cancelar» and archives on confirm with a toast', async () => {
    const archived = { ...folder, archivedAt: '2026-02-01T00:00:00.000Z' };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(archived), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Archivar carpeta Ventas' }));
    const dialog = screen.getByTestId('confirm-dialog');
    expect(within(dialog).getByText(/pasan a «Sin carpeta»/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Archivar carpeta Ventas' }));
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, archivar' }));
    await screen.findByText('Carpeta archivada · chats en Sin carpeta');
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/setup/chat-folders/${folder.id}`,
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ archived: true }) }),
    );
  });

  it('asks before deleting a rule and deletes it on confirm', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    renderPage([rule]);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar regla WhatsApp → Ventas' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, eliminar' }));
    await screen.findByText('Regla eliminada');
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/setup/chat-folder-rules/${rule.id}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(screen.queryByRole('button', { name: 'Eliminar regla WhatsApp → Ventas' })).toBeNull();
  });
});

describe('ChatFoldersPage rule channel', () => {
  it('offers Correo as a channel and describes a rule for it in plain words', () => {
    renderPage([{ ...rule, matchChannel: 'Email', matchNeedsHuman: false } as ChatFolderRuleDto]);
    expect(screen.getByRole('option', { name: 'Correo' })).toBeTruthy();
    const row = screen.getByRole('listitem', { name: 'Carpeta Ventas' });
    expect(within(row).getByText(/viene por Correo/)).toBeTruthy();
  });
});

describe('ChatFoldersPage write grant', () => {
  const WRITE_CONTROLS = [
    /^Crear carpeta$/,
    /^Crear regla$/,
    /^Renombrar$/,
    /^Archivar carpeta Ventas$/,
    /^Subir Ventas$/,
    /^Bajar Ventas$/,
    /^Eliminar regla/,
  ];
  const offered = () =>
    WRITE_CONTROLS.filter((name) => screen.queryByRole('button', { name }));

  it('offers every write control with tool.chat-folders:execute and no read-only note', () => {
    renderPage([rule]);
    expect(offered()).toHaveLength(WRITE_CONTROLS.length);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it.each([
    ['setup:manage alone', { permissions: new Set(['setup:manage']), loading: false, error: null }],
    ['permissions still loading', { permissions: new Set<string>(), loading: true, error: null }],
    ['/me failed', { permissions: new Set<string>(), loading: false, error: 'HTTP 500' }],
  ])('is read-only with %s: lists folders and rules, offers no write control', (_, state) => {
    useEffectivePermissions.mockReturnValue(state);
    renderPage([rule]);
    expect(offered()).toEqual([]);
    expect(screen.queryByPlaceholderText('Ventas')).toBeNull();
    expect(screen.getByRole('note').textContent).toMatch(/Solo lectura/);
    const row = screen.getByRole('listitem', { name: 'Carpeta Ventas' });
    expect(within(row).getByText('Cuando viene por WhatsApp y pide una persona.')).toBeTruthy();
    expect(screen.getByText('WhatsApp → Ventas')).toBeTruthy();
  });
});
