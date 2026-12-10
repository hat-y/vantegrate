// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChangePasswordForm } from '../ChangePasswordForm';

const fetchMock = vi.fn();
const assign = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { assign });
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  assign.mockReset();
  vi.unstubAllGlobals();
});

function fill(current: string, next: string, confirm = next) {
  fireEvent.change(screen.getByLabelText('Contraseña actual'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('Repetir nueva contraseña'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Cambiar contraseña' }));
}

describe('ChangePasswordForm', () => {
  it('explains the forced change only for a temporary password', () => {
    const { unmount } = render(<ChangePasswordForm forced />);
    expect(screen.getByText(/Tu contraseña es temporal/)).toBeTruthy();
    unmount();
    render(<ChangePasswordForm forced={false} />);
    expect(screen.queryByText(/Tu contraseña es temporal/)).toBeNull();
  });

  it('refuses short, repeated and unconfirmed passwords without calling the server', async () => {
    render(<ChangePasswordForm forced />);
    fill('Temporal-pass-123', 'corta');
    expect((await screen.findByRole('alert')).textContent).toMatch(/al menos 12 caracteres/);
    fill('Temporal-pass-123', 'Temporal-pass-123');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/distinta de la actual/));
    fill('Temporal-pass-123', 'Nueva-clave-segura-1', 'Nueva-clave-segura-2');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/no coincide/));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts both passwords, then goes to the landing route', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, revoked: 0 }) });
    render(<ChangePasswordForm forced />);
    fill('Temporal-pass-123', 'Nueva-clave-segura-1');
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/inicio'));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/auth/password');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      currentPassword: 'Temporal-pass-123',
      newPassword: 'Nueva-clave-segura-1',
    });
  });

  it('shows the server error and stays on the page', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'La contraseña actual no es correcta.' }),
    });
    render(<ChangePasswordForm forced={false} />);
    fill('mal', 'Nueva-clave-segura-1');
    expect((await screen.findByRole('alert')).textContent).toBe('La contraseña actual no es correcta.');
    expect(assign).not.toHaveBeenCalled();
  });
});
