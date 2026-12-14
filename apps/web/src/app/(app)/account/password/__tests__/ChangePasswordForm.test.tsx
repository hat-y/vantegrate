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

const save = () => screen.getByRole('button', { name: 'Cambiar contraseña' }) as HTMLButtonElement;

function type(current: string, next: string, confirm = next) {
  fireEvent.change(screen.getByLabelText('Contraseña actual'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('Repetir nueva contraseña'), { target: { value: confirm } });
}

function fill(current: string, next: string, confirm = next) {
  type(current, next, confirm);
  fireEvent.click(save());
}

describe('ChangePasswordForm', () => {
  it('explains the forced change only for a temporary password', () => {
    const { unmount } = render(<ChangePasswordForm forced />);
    expect(screen.getByText(/Tu contraseña es temporal/)).toBeTruthy();
    unmount();
    render(<ChangePasswordForm forced={false} />);
    expect(screen.queryByText(/Tu contraseña es temporal/)).toBeNull();
  });

  it('keeps the button disabled for weak, repeated and unconfirmed passwords and never calls the server', () => {
    render(<ChangePasswordForm forced />);
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('Sin contraseña');
    type('Temporal-pass-123', 'corta');
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('Muy débil');
    expect(save().disabled).toBe(true);
    type('Temporal-pass-123', '12345678');
    expect(save().disabled).toBe(true);
    type('Temporal-pass-123', 'Temporal-pass-123');
    expect(screen.getByRole('alert').textContent).toMatch(/distinta de la actual/);
    expect(save().disabled).toBe(true);
    type('Temporal-pass-123', 'Nueva-clave-segura-1', 'Nueva-clave-segura-2');
    expect(screen.getByRole('alert').textContent).toMatch(/no coincide/);
    expect(save().disabled).toBe(true);
    fireEvent.click(save());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the email of the account: a password built from it is weaker', () => {
    render(<ChangePasswordForm forced={false} email="laura.benitez@x.test" />);
    type('actual', 'benitezXk9!Qz');
    const withEmail = screen.getByRole('meter').getAttribute('aria-valuenow');
    cleanup();
    render(<ChangePasswordForm forced={false} />);
    type('actual', 'benitezXk9!Qz');
    expect(Number(withEmail)).toBeLessThan(Number(screen.getByRole('meter').getAttribute('aria-valuenow')));
  });

  it('accepts a 8-character password of level Media', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ success: true, revoked: 0 }) });
    render(<ChangePasswordForm forced />);
    type('Temporal-pass-123', 'Zq7!mK2p');
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/inicio'));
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
