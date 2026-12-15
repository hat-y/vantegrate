// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';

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
  render(<ToastProvider>{await AccountPage()}</ToastProvider>);

describe('«Mi perfil» page', () => {
  it('has the title and the two sections', async () => {
    fetchMe.mockResolvedValue(me());
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Mi perfil' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Datos personales' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Seguridad' })).toBeTruthy();
  });

  it('shows email and permission set as plain read-only text, not as fields', async () => {
    fetchMe.mockResolvedValue(me());
    await renderPage();
    const data = screen.getByRole('region', { name: 'Datos personales' });
    expect(within(data).getByText('ana@sapsa.com')).toBeTruthy();
    expect(within(data).getByText('Es con el que iniciás sesión.')).toBeTruthy();
    expect(within(data).getByText('Operador')).toBeTruthy();
    expect(within(data).queryByLabelText('Email')).toBeNull();
    expect(within(data).getAllByRole('textbox')).toHaveLength(1);
  });

  it('labels the line «Conjunto de permisos», not «Rol»', async () => {
    fetchMe.mockResolvedValue(me());
    await renderPage();
    const data = screen.getByRole('region', { name: 'Datos personales' });
    expect(within(data).getByText('Conjunto de permisos')).toBeTruthy();
    expect(within(data).queryByText('Rol')).toBeNull();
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

  it('saves the new name', async () => {
    fetchMe.mockResolvedValue(me());
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ displayName: 'Ana María' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await renderPage();
    const field = screen.getByLabelText('Nombre') as HTMLInputElement;
    expect(field.value).toBe('Ana Pérez');
    fireEvent.change(field, { target: { value: 'Ana María' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Guardamos tu nombre')).toBeTruthy();
  });

  it('has the change password form with the strength meter inside Seguridad', async () => {
    fetchMe.mockResolvedValue(me());
    await renderPage();
    const security = screen.getByRole('region', { name: 'Seguridad' });
    expect(security.id).toBe('seguridad');
    expect(within(security).getByLabelText('Contraseña actual')).toBeTruthy();
    expect(within(security).getByLabelText('Nueva contraseña')).toBeTruthy();
    expect(within(security).getByRole('button', { name: 'Cambiar contraseña' })).toBeTruthy();
    fireEvent.change(within(security).getByLabelText('Nueva contraseña'), { target: { value: 'abc' } });
    expect(security.querySelector('[role="meter"], [role="progressbar"], [id$="-hint"]')).toBeTruthy();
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
