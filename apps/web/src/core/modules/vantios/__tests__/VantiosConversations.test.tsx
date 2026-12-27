// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

vi.mock('next/navigation', () => ({ usePathname: () => '/arconte/mesa', useRouter: () => ({ refresh: vi.fn() }) }));

import { VantiosChat } from '../VantiosChat';

interface Call {
  url: string;
  method: string;
  body: unknown;
}

let calls: Call[];
let threads: { id: string; title: string; updatedAt: string }[];
let canDeleteHistory: boolean;
let patchStatus: number;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function installFetch() {
  calls = [];
  threads = [
    { id: 't1', title: 'Cierre de mes', updatedAt: '2026-01-02T10:00:00Z' },
    { id: 't2', title: 'Pedidos pendientes', updatedAt: '2026-01-01T10:00:00Z' },
  ];
  canDeleteHistory = true;
  patchStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url.startsWith('/api/ai/threads?') || (url === '/api/ai/threads' && method === 'GET')) {
        return json({ items: threads, nextCursor: null, canDeleteHistory });
      }
      if (url === '/api/ai/threads' && method === 'DELETE') {
        if (!canDeleteHistory) return json({ detail: 'Tu organización no permite borrar el historial de VantiOS.' }, 403);
        threads = [];
        return new Response(null, { status: 204 });
      }
      const one = /^\/api\/ai\/threads\/(t\d)$/.exec(url);
      if (one && method === 'PATCH') {
        if (patchStatus !== 200) return json({}, patchStatus);
        const title = (JSON.parse(String(init.body)) as { title: string }).title;
        threads = threads.map((t) => (t.id === one[1] ? { ...t, title } : t));
        return json({ id: one[1], title, createdAt: '', updatedAt: '' });
      }
      if (one && method === 'DELETE') {
        threads = threads.filter((t) => t.id !== one[1]);
        return new Response(null, { status: 204 });
      }
      if (one && method === 'GET') {
        const t = threads.find((x) => x.id === one[1]);
        if (!t) return json({}, 404);
        return json({
          id: t.id,
          title: t.title,
          createdAt: t.updatedAt,
          updatedAt: t.updatedAt,
          messages: [{ id: 'm1', role: 'user', content: 'Pregunta vieja', toolTrace: [], createdAt: t.updatedAt }],
        });
      }
      return json({}, 404);
    }),
  );
}

/** A button of one history row ("Renombrar conversación" / "Borrar conversación"). */
function rowButton(title: string, name: string) {
  const row = screen.getByText(title).closest('li') as HTMLElement;
  return within(row).getByRole('button', { name });
}

const writes = () => calls.filter((c) => c.method === 'PATCH' || c.method === 'DELETE');

async function openHistory() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
  await screen.findByRole('complementary', { name: 'VantiOS' });
  fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
  await screen.findByText('Cierre de mes');
}

beforeEach(() => {
  installFetch();
  window.localStorage.clear();
  window.sessionStorage.clear();
  seedNavigationForTests([
    createNavApp({
      id: 'arconte',
      label: 'Arconte',
      icon: 'arconte',
      tabs: [{ id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' }],
    }),
  ]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

describe('renaming a conversation', () => {
  it('turns the title into an input; Enter saves the trimmed name with a PATCH', async () => {
    render(<VantiosChat username="Lucía" />);
    await openHistory();
    fireEvent.click(rowButton('Cierre de mes', 'Renombrar conversación'));
    const input = screen.getByLabelText('Nombre de la conversación') as HTMLInputElement;
    expect(input.value).toBe('Cierre de mes');
    expect(input.maxLength).toBe(120);
    fireEvent.change(input, { target: { value: '  Cierre de enero  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('Cierre de enero');
    expect(writes()).toEqual([{ url: '/api/ai/threads/t1', method: 'PATCH', body: { title: 'Cierre de enero' } }]);
    expect(screen.queryByLabelText('Nombre de la conversación')).toBeNull();
  });

  it('Esc cancels without a request and without leaving the history view', async () => {
    render(<VantiosChat username="Lucía" />);
    await openHistory();
    fireEvent.click(rowButton('Cierre de mes', 'Renombrar conversación'));
    const input = screen.getByLabelText('Nombre de la conversación');
    fireEvent.change(input, { target: { value: 'Otro' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByLabelText('Nombre de la conversación')).toBeNull();
    expect(screen.getByText('Cierre de mes')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Historial' }).getAttribute('aria-pressed')).toBe('true');
    expect(writes()).toEqual([]);
  });

  it('an empty or unchanged name sends nothing, and a failed save keeps the input with a message', async () => {
    render(<VantiosChat username="Lucía" />);
    await openHistory();
    fireEvent.click(rowButton('Cierre de mes', 'Renombrar conversación'));
    let input = screen.getByLabelText('Nombre de la conversación');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(rowButton('Cierre de mes', 'Renombrar conversación'));
    input = screen.getByLabelText('Nombre de la conversación');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(writes()).toEqual([]);

    patchStatus = 500;
    fireEvent.click(rowButton('Cierre de mes', 'Renombrar conversación'));
    input = screen.getByLabelText('Nombre de la conversación');
    fireEvent.change(input, { target: { value: 'Nuevo' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudo cambiar el nombre. Probá de nuevo.');
    expect(screen.getByLabelText('Nombre de la conversación')).toBeTruthy();
  });
});

describe('deleting one conversation', () => {
  it('asks first: cancel keeps it, confirm sends DELETE and removes only that row', async () => {
    render(<VantiosChat username="Lucía" />);
    await openHistory();
    fireEvent.click(rowButton('Pedidos pendientes', 'Borrar conversación'));
    let dialog = within(await screen.findByTestId('confirm-dialog'));
    expect(screen.getByText('La conversación se borra y no se puede recuperar.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }));
    expect(writes()).toEqual([]);
    expect(screen.getByText('Pedidos pendientes')).toBeTruthy();

    fireEvent.click(rowButton('Pedidos pendientes', 'Borrar conversación'));
    dialog = within(await screen.findByTestId('confirm-dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(screen.queryByText('Pedidos pendientes')).toBeNull());
    expect(writes()).toEqual([{ url: '/api/ai/threads/t2', method: 'DELETE', body: undefined }]);
    expect(screen.getByText('Cierre de mes')).toBeTruthy();
  });

  it('deleting the open conversation resets the panel to a new one', async () => {
    window.sessionStorage.setItem('vantios-thread', 't1');
    render(<VantiosChat username="Lucía" />);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/threads/t1')).toBe(true));
    await openHistory();
    fireEvent.click(rowButton('Cierre de mes', 'Borrar conversación'));
    fireEvent.click(within(await screen.findByTestId('confirm-dialog')).getByRole('button', { name: 'Borrar' }));
    await waitFor(() => expect(screen.queryByText('Cierre de mes')).toBeNull());
    expect(window.sessionStorage.getItem('vantios-thread')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
    expect(screen.getByText('Hola, Lucía')).toBeTruthy();
    expect(screen.queryByText('Pregunta vieja')).toBeNull();
  });
});

describe('deleting the whole history from Preferencias', () => {
  async function openPrefs() {
    fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
    await screen.findByRole('complementary', { name: 'VantiOS' });
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
  }

  it('confirms, sends DELETE /api/ai/threads and starts a new conversation', async () => {
    window.sessionStorage.setItem('vantios-thread', 't1');
    render(<VantiosChat username="Lucía" />);
    await screen.findByText('Pregunta vieja', {}, { timeout: 3000 }).catch(() => undefined);
    await openPrefs();
    await waitFor(() => expect(calls.some((c) => c.url.startsWith('/api/ai/threads?'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    const dialog = within(await screen.findByTestId('confirm-dialog'));
    expect(screen.getByText('Se borran todas tus conversaciones con VantiOS y no se pueden recuperar.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }));
    expect(writes()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    fireEvent.click(within(await screen.findByTestId('confirm-dialog')).getByRole('button', { name: 'Borrar historial' }));
    await waitFor(() => expect(writes()).toEqual([{ url: '/api/ai/threads', method: 'DELETE', body: undefined }]));
    await waitFor(() => expect(window.sessionStorage.getItem('vantios-thread')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
    expect(screen.getByText('Hola, Lucía')).toBeTruthy();
  });

  it('is disabled with an explanation when the organization does not allow it', async () => {
    canDeleteHistory = false;
    render(<VantiosChat username="Lucía" />);
    await openPrefs();
    await screen.findByText('Tu organización no permite borrar el historial.');
    const button = screen.getByRole('button', { name: 'Borrar' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('shows the server answer when the setting changed after the panel loaded', async () => {
    render(<VantiosChat username="Lucía" />);
    await openPrefs();
    await waitFor(() => expect(calls.some((c) => c.url.startsWith('/api/ai/threads?'))).toBe(true));
    canDeleteHistory = false;
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }));
    fireEvent.click(within(await screen.findByTestId('confirm-dialog')).getByRole('button', { name: 'Borrar historial' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Tu organización no permite borrar el historial de VantiOS.',
    );
  });
});
