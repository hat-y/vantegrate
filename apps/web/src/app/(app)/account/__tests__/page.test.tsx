// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('server-only', () => ({}));
const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
const fetchMe = vi.fn();
vi.mock('@/core/auth/me', () => ({ fetchMe: () => fetchMe() }));
vi.mock('@/core/lib/backServerFetch', () => ({ backServerFetch: async () => null }));
vi.mock('@/core/auth/useLogout', () => ({ useLogout: () => vi.fn() }));

import AccountPage from '../page';
import ChangePasswordPage from '../password/page';

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  fetchMe.mockReset();
  refresh.mockReset();
  vi.unstubAllGlobals();
});

const me = (over: Record<string, unknown> = {}) => ({
  kind: 'ok',
  modules: [],
  defaultAppSlug: null,
  user: {
    email: 'ana@sapsa.com',
    displayName: 'Ana Pérez',
    permissionSetLabel: 'Operador',
    permissions: [],
    mustChangePassword: false,
    ...over,
  },
});
const renderPage = async () =>
  render(
    <QueryTestWrapper>
      <ToastProvider>{await AccountPage()}</ToastProvider>
    </QueryTestWrapper>,
  );

describe('«Mi perfil» page', () => {
  it('has the title and its sections', async () => {
    fetchMe.mockResolvedValue(me());
    fetchMock.mockImplementation(async (url: string) => new Response(url === '/api/account/sessions' ? '{"sessions":[]}' : 'null'));
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Datos personales' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Cómo entrás' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Dónde está abierta' })).toBeTruthy();
  });

  it('shows email and permission set as plain read-only text, not as fields', async () => {
    fetchMe.mockResolvedValue(me());
    await renderPage();
    const access = screen.getByRole('region', { name: 'Cómo entrás' });
    expect(within(access).getByText('ana@sapsa.com')).toBeTruthy();
    expect(within(access).queryByRole('textbox')).toBeNull();
    const head = screen.getByRole('region', { name: 'Tu cuenta' });
    expect(within(head).getByText('Operador')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Datos personales' })).getAllByRole('textbox')).toHaveLength(3);
    expect(screen.queryByText('Rol')).toBeNull();
  });

  it('says «Sin conjunto de permisos» when /me has no permission set label', async () => {
    fetchMe.mockResolvedValue(me({ permissionSetLabel: undefined }));
    await renderPage();
    expect(screen.getByText('Sin conjunto de permisos')).toBeTruthy();
    cleanup();
    fetchMe.mockResolvedValue(me({ permissionSetLabel: null }));
    await renderPage();
    expect(screen.getByText('Sin conjunto de permisos')).toBeTruthy();
  });

  it('inside «Ver como» shows the name and offers nothing to edit of that person', async () => {
    fetchMe.mockResolvedValue({ ...me(), actingAs: { adminDisplayName: 'Ada', userDisplayName: 'Ana Pérez' } });
    fetchMock.mockImplementation(async () => new Response('null'));
    await renderPage();
    const details = screen.getByRole('region', { name: 'Datos personales' });
    expect(within(details).getByText('Ana Pérez')).toBeTruthy();
    expect(within(details).queryByRole('textbox')).toBeNull();
    expect(within(details).queryByRole('button')).toBeNull();
    expect(within(details).queryByText(/Cargo|Teléfono/)).toBeNull();
  });

  it('saves the details', async () => {
    fetchMe.mockResolvedValue(me());
    fetchMock.mockImplementation(async (url: string) =>
      new Response(JSON.stringify(
        url === '/api/account/details' ? { displayName: 'Ana María', jobTitle: null, phone: null } : url === '/api/account/sessions' ? { sessions: [] } : null,
      ), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await renderPage();
    const field = screen.getByLabelText('Nombre') as HTMLInputElement;
    expect(field.value).toBe('Ana Pérez');
    fireEvent.change(field, { target: { value: 'Ana María' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/account/details')).toHaveLength(1);
    expect(screen.getByText('Guardamos tus datos')).toBeTruthy();
  });

  it('keeps the #seguridad anchor on «Cómo entrás», where the password is changed', async () => {
    fetchMe.mockResolvedValue(me());
    fetchMock.mockImplementation(async (url: string) => new Response(url === '/api/account/sessions' ? '{"sessions":[]}' : 'null'));
    await renderPage();
    const access = screen.getByRole('region', { name: 'Cómo entrás' });
    expect(access.id).toBe('seguridad');
    fireEvent.click(within(access).getByRole('button', { name: 'Cambiar contraseña' }));
    const dialog = screen.getByRole('dialog', { name: 'Cambiar contraseña' });
    fireEvent.change(within(dialog).getByLabelText('Nueva contraseña'), { target: { value: 'abc' } });
    expect(within(dialog).getByRole('meter')).toBeTruthy();
  });
});

describe('/account/password', () => {
  it('still serves the forced change: password form only, with the temporary-password copy', async () => {
    fetchMe.mockResolvedValue(me({ mustChangePassword: true }));
    render(<ToastProvider>{await ChangePasswordPage()}</ToastProvider>);
    expect(screen.getByRole('heading', { level: 1, name: 'Cambiar contraseña' })).toBeTruthy();
    expect(screen.getByText(/Tu contraseña es temporal/)).toBeTruthy();
    expect(screen.queryByLabelText('Nombre')).toBeNull();
    expect(screen.queryByText('Tu nombre')).toBeNull();
  });

  it('sends a regular visit to Mi perfil › Seguridad', async () => {
    fetchMe.mockResolvedValue(me());
    await expect(ChangePasswordPage()).rejects.toThrow('REDIRECT:/account#seguridad');
  });
});
