// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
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
  fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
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
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Demasiados intentos');
    expect(alert.textContent).toContain('Demasiados intentos de inicio de sesión. Esperá unos minutos');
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
  it('shows and hides the password, and marks both fields invalid after a wrong login', async () => {
    stubLogin(401, { error: 'Correo o contraseña incorrectos.' });
    render(<LoginPage />);
    const pw = screen.getByLabelText('Contraseña') as HTMLInputElement;
    expect(pw.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
    expect(pw.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar contraseña' }));
    expect(pw.type).toBe('password');
    submit('ana@sapsa.com', 'bad');
    await screen.findByRole('alert');
    expect(pw.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Correo electrónico').getAttribute('aria-invalid')).toBe('true');
  });

  it('names the client of the host in the title and keeps the left panel Vantegrate-only', () => {
    vi.stubGlobal('location', { ...window.location, host: 'bravik.vantegrate.com', search: '' });
    render(<LoginPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciá sesión en Bravik');
    expect(screen.queryByText(/bravik\.vantegrate\.com/)).toBeNull();
  });

  it('on a bare host the page names no client', () => {
    render(<LoginPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Iniciá sesión');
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
    expect((await screen.findByRole('status')).textContent).toContain('Listo, ya podés iniciar sesión');
    window.history.replaceState(null, '', '/login');
    cleanup();
    render(<LoginPage />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('login page failures', () => {
  it('never prints a technical answer', async () => {
    stubLogin(502, { error: 'upstream connect error: ECONNREFUSED 127.0.0.1:3000' });
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo iniciar sesión. Intentá de nuevo.',
    );
  });

  it.each([
    'Por favor, introduce tu correo y contraseña.',
    'No se pudo contactar el servicio de autenticación.',
    'El servicio de autenticación no responde. Intentá de nuevo en unos minutos.',
    'Respuesta inválida del servicio de autenticación.',
    'Error de autenticación.',
  ])('keeps the message «%s»', async (message) => {
    stubLogin(502, { error: message });
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });
});
