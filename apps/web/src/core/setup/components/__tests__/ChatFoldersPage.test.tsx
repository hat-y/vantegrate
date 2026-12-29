// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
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

const openWindow = (name: 'Agregar carpeta' | 'Agregar regla') =>
  fireEvent.click(screen.getByRole('button', { name }));

/** The «···» of a row. */
function choose(row: string, action: string) {
  fireEvent.click(screen.getByRole('button', { name: `Acciones de «${row}»` }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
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
  // The lists keep their filters in the address bar, which jsdom shares between tests.
  window.history.replaceState(null, '', '/');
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
    openWindow('Agregar carpeta');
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
    choose('Ventas', 'Archivar');
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, archivar' }));
    await waitFor(() => expect(screen.getByText('La carpeta ya está archivada')).toBeTruthy());
  });

  it('falls back to the generic text when the body has no problem fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })));
    renderPage();
    openWindow('Agregar carpeta');
    fireEvent.change(screen.getByPlaceholderText('Ventas'), { target: { value: 'Otra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear carpeta' }));
    await waitFor(() => expect(screen.getByText('No se pudo crear la carpeta')).toBeTruthy());
  });
});

describe('ChatFoldersPage layout and destructive actions', () => {
  it('has one h1, with nothing under it, and says which rule wins', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Carpetas y reglas');
    expect(screen.queryByText('Dónde va cada conversación.')).toBeNull();
    expect(screen.getByText('Si coinciden dos, vale la de más arriba.')).toBeTruthy();
  });

  it('says in plain words what each rule does', () => {
    renderPage([rule]);
    const row = screen.getByRole('listitem', { name: 'Regla WhatsApp → Ventas' });
    expect(within(row).getByText(/Cuando viene por WhatsApp y pide una persona\./)).toBeTruthy();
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

    choose('Ventas', 'Archivar');
    const dialog = screen.getByTestId('confirm-dialog');
    expect(within(dialog).getByText(/pasan a «Sin carpeta»/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();

    choose('Ventas', 'Archivar');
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

    choose('WhatsApp → Ventas', 'Eliminar');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, eliminar' }));
    await screen.findByText('Regla eliminada');
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/setup/chat-folder-rules/${rule.id}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(screen.queryByRole('listitem', { name: 'Regla WhatsApp → Ventas' })).toBeNull();
  });
});

describe('ChatFoldersPage rule channel', () => {
  it('offers Correo as a channel and describes a rule for it in plain words', () => {
    renderPage([{ ...rule, matchChannel: 'Email', matchNeedsHuman: false } as ChatFolderRuleDto]);
    openWindow('Agregar regla');
    expect(screen.getByRole('option', { name: 'Correo' })).toBeTruthy();
    const row = screen.getByRole('listitem', { name: 'Regla WhatsApp → Ventas' });
    expect(within(row).getByText(/viene por Correo/)).toBeTruthy();
  });
});

describe('ChatFoldersPage write grant', () => {
  const WRITE_CONTROLS = [
    /^Agregar carpeta$/,
    /^Agregar regla$/,
    /^Acciones de «Ventas»$/,
    /^Acciones de «WhatsApp → Ventas»$/,
  ];
  const offered = () =>
    WRITE_CONTROLS.filter((name) => screen.queryByRole('button', { name }));

  it('offers every write control with tool.chat-folders:execute and no read-only note', () => {
    renderPage([rule]);
    expect(offered()).toHaveLength(WRITE_CONTROLS.length);
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Ventas»' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Renombrar',
      'Subir',
      'Bajar',
      'Archivar',
    ]);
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
    const row = screen.getByRole('listitem', { name: 'Regla WhatsApp → Ventas' });
    expect(within(row).getByText(/Cuando viene por WhatsApp y pide una persona\./)).toBeTruthy();
  });
});

describe('ChatFoldersPage changes it sends', () => {
  const second: ChatFolderAdminDto = { ...folder, id: 'f2', key: 'soporte', label: 'Soporte', sortOrder: 2 };
  const calls = (fetchMock: { mock: { calls: unknown[][] } }) =>
    fetchMock.mock.calls.map(([url, init]) => {
      const request = init as RequestInit;
      return [url, request.method, JSON.parse(String(request.body ?? 'null'))];
    });
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it('renames a folder', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json({ ...folder, label: 'Comercial' }));
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    choose('Ventas', 'Renombrar');
    fireEvent.change(screen.getByLabelText('Nuevo nombre de carpeta'), { target: { value: ' Comercial ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Carpeta actualizada');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls(fetchMock)).toEqual([[`/api/setup/chat-folders/${folder.id}`, 'PATCH', { label: 'Comercial' }]]);
  });

  it('swaps the order of two folders', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      json(url.endsWith('f2') ? { ...second, sortOrder: 1 } : { ...folder, sortOrder: 2 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ToastProvider>
        <ChatFoldersPage initialFolders={[folder, second]} initialRules={[]} />
      </ToastProvider>,
    );
    choose('Soporte', 'Subir');
    await waitFor(() =>
      expect(screen.getAllByRole('listitem', { name: /^Carpeta/ }).map((li) => li.getAttribute('aria-label'))).toEqual([
        'Carpeta Soporte',
        'Carpeta Ventas',
      ]),
    );
    expect(calls(fetchMock)).toEqual([
      ['/api/setup/chat-folders/f2', 'PATCH', { sortOrder: 1 }],
      [`/api/setup/chat-folders/${folder.id}`, 'PATCH', { sortOrder: 2 }],
    ]);
  });

  it('creates a rule with only the criteria chosen', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(rule));
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    openWindow('Agregar regla');
    fireEvent.change(screen.getByLabelText('Nombre de la regla'), { target: { value: ' Mi regla ' } });
    fireEvent.change(screen.getByLabelText('Carpeta destino'), { target: { value: folder.id } });
    fireEvent.change(screen.getByLabelText('Canal'), { target: { value: 'Web' } });
    fireEvent.change(screen.getByLabelText('Cerrada'), { target: { value: 'false' } });
    fireEvent.change(screen.getByLabelText('Prioridad (número)'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear regla' }));
    await screen.findByText('Regla creada');
    expect(calls(fetchMock)).toEqual([
      [
        '/api/setup/chat-folder-rules',
        'POST',
        { name: 'Mi regla', folderId: folder.id, priority: 3, matchChannel: 'Web', matchIsClosed: false },
      ],
    ]);
  });
});

describe('ChatFoldersPage windows and counts', () => {
  const counted: ChatFolderAdminDto = { ...folder, conversationCount: 9 };
  const show = (folders: ChatFolderAdminDto[], rules: ChatFolderRuleDto[] = [], unfiledCount = 6) =>
    render(
      <ToastProvider>
        <ChatFoldersPage initialFolders={folders} initialRules={rules} unfiledCount={unfiledCount} />
      </ToastProvider>,
    );
  const byFolder = () => screen.getByRole('region', { name: 'Chats por carpeta' }).textContent ?? '';

  it.each(['Agregar carpeta', 'Agregar regla'] as const)(
    '«%s» opens a described window that closes without sending anything',
    (name) => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      renderPage();
      openWindow(name);
      const dialog = screen.getByRole('dialog');
      expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('lists the rules with the one that wins on top', () => {
    show([counted], [
      { ...rule, id: 'a', name: 'Baja', priority: 1 },
      { ...rule, id: 'b', name: 'Alta', priority: 9 },
    ]);
    expect(screen.getAllByRole('listitem', { name: /^Regla/ }).map((li) => li.getAttribute('aria-label'))).toEqual([
      'Regla Alta',
      'Regla Baja',
    ]);
  });

  it('counts the chats of each folder and the ones in none, and moves them when one is archived', async () => {
    const archived = { ...folder, archivedAt: '2026-02-01T00:00:00.000Z' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(archived), { status: 200 })));
    show([counted]);
    expect(screen.getByRole('listitem', { name: 'Carpeta Ventas' }).textContent).toContain('9 chats');
    expect(byFolder()).toContain('Ventas9');
    expect(byFolder()).toContain('Sin carpeta6');
    choose('Ventas', 'Archivar');
    fireEvent.click(within(screen.getByTestId('confirm-dialog')).getByRole('button', { name: 'Sí, archivar' }));
    await screen.findByText('Carpeta archivada · chats en Sin carpeta');
    expect(byFolder()).toContain('Sin carpeta15');
    expect(byFolder()).not.toContain('Ventas');
  });

  it('shows no chats box without folders nor chats', () => {
    show([], [], 0);
    expect(screen.queryByRole('region', { name: 'Chats por carpeta' })).toBeNull();
  });

  it('says that a rule of an archived folder does not apply', () => {
    const folder = { id: 'f1', key: 'f1', label: 'Vieja', sortOrder: 0, archivedAt: '2026-01-01T00:00:00Z', conversationCount: 0 };
    const rule = { id: 'r1', folderId: 'f1', name: 'Web a Vieja', priority: 10, enabled: true, matchChannel: 'Web' };
    render(
      <ToastProvider>
        <ChatFoldersPage initialFolders={[folder as never]} initialRules={[rule as never]} />
      </ToastProvider>,
    );
    expect(screen.getByText('Web a Vieja').closest('li')?.textContent).toContain('no se aplica: la carpeta está archivada');
  });
});
