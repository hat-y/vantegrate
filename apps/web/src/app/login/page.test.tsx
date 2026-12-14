// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string }) => <img alt={p.alt} />,
}));

import LoginPage from './page';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function submit(email = 'ana@sapsa.com', password = 'Secret-123') {
  fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

function stubLogin(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('login page (email)', () => {
  it('posts {email, password} to /api/auth/login and goes to the landing route', async () => {
    const fetchMock = stubLogin(200, { success: true, expiresIn: 900 });
    render(<LoginPage />);
    submit();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/inicio'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/login');
    expect(JSON.parse(init.body)).toEqual({ email: 'ana@sapsa.com', password: 'Secret-123' });
  });

  it('wrong password: shows the Spanish error and does not navigate', async () => {
    stubLogin(401, { error: 'Correo o contraseña incorrectos.' });
    render(<LoginPage />);
    submit('ana@sapsa.com', 'bad');
    expect((await screen.findByRole('alert')).textContent).toBe('Correo o contraseña incorrectos.');
    expect(push).not.toHaveBeenCalled();
  });

  it('login limit (429): shows the rate-limit message', async () => {
    stubLogin(429, {
      error: 'Demasiados intentos de inicio de sesión. Esperá unos minutos e intentá de nuevo.',
    });
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Demasiados intentos de inicio de sesión/);
    expect(push).not.toHaveBeenCalled();
  });

  it('network failure: generic connection message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Error de conexión. Por favor, intentá de nuevo.',
    );
  });
  it('links to the public password recovery page', () => {
    stubLogin(200, {});
    render(<LoginPage />);
    expect(screen.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).getAttribute('href')).toBe(
      '/olvide-contrasena',
    );
  });

  it('after spending a password link (?reset=ok) shows the success banner', async () => {
    window.history.replaceState(null, '', '/login?reset=ok');
    render(<LoginPage />);
    expect((await screen.findByRole('status')).textContent).toBe('Listo, ya podés iniciar sesión');
    window.history.replaceState(null, '', '/login');
    cleanup();
    render(<LoginPage />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
