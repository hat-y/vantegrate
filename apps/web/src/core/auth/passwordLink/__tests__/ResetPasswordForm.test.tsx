// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

import { ResetPasswordForm } from '../ResetPasswordForm';

const TOKEN = 'tok_SECRET-123';
const GOOD = 'Una-clave-bien-larga-1';

type Reply = { status: number; body: unknown };
let tokenReply: Reply;
let resetReply: Reply;
let calls: { url: string; init?: RequestInit }[];

const res = (r: Reply) =>
  new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  tokenReply = {
    status: 200,
    body: { purpose: 'invite', displayName: 'Ana', emailMasked: 'a***@x.test', expiresAt: 'x' },
  };
  resetReply = { status: 200, body: { success: true } };
  window.history.replaceState(null, '', `/restablecer-contrasena?token=${TOKEN}`);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.startsWith('/api/auth/password/token/') ? res(tokenReply) : res(resetReply);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replace.mockReset();
});

function fill(password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText('Contraseña', { selector: 'input' }), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Repetir contraseña'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: /^(Crear|Guardar) contraseña$/ }));
}

describe('/restablecer-contrasena', () => {
  it('invitation: asks the backend about the token, titles it «Creá tu contraseña» and removes the token from the address', async () => {
    render(<ResetPasswordForm />);
    expect(await screen.findByRole('heading', { name: 'Creá tu contraseña' })).toBeTruthy();
    expect(calls[0].url).toBe(`/api/auth/password/token/${TOKEN}`);
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('recovery: titles it «Elegí una contraseña nueva»', async () => {
    tokenReply = { status: 200, body: { purpose: 'reset', displayName: 'Ana', emailMasked: 'a***@x.test', expiresAt: 'x' } };
    render(<ResetPasswordForm />);
    expect(await screen.findByRole('heading', { name: 'Elegí una contraseña nueva' })).toBeTruthy();
  });

  it('invalid link: says so and offers a new one', async () => {
    tokenReply = { status: 410, body: { code: 'LINK_INVALID', error: 'x' } };
    render(<ResetPasswordForm />);
    expect((await screen.findByRole('alert')).textContent).toContain('El enlace no es válido o ya se usó.');
    expect(screen.getByRole('link', { name: 'Pedir un enlace nuevo' }).getAttribute('href')).toBe('/olvide-contrasena');
    expect(screen.queryByLabelText('Repetir contraseña')).toBeNull();
  });

  it('expired link: «El enlace venció»', async () => {
    tokenReply = { status: 410, body: { code: 'LINK_EXPIRED', error: 'x' } };
    render(<ResetPasswordForm />);
    expect((await screen.findByRole('alert')).textContent).toContain('El enlace venció.');
    expect(screen.getByRole('link', { name: 'Pedir un enlace nuevo' }).getAttribute('href')).toBe('/olvide-contrasena');
  });

  it('no token in the address: invalid without asking the backend', async () => {
    window.history.replaceState(null, '', '/restablecer-contrasena');
    render(<ResetPasswordForm />);
    expect((await screen.findByRole('alert')).textContent).toContain('no es válido');
    expect(calls).toEqual([]);
  });

  it('a backend outage is not reported as a dead link', async () => {
    tokenReply = { status: 502, body: { error: 'x' } };
    render(<ResetPasswordForm />);
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos comprobar el enlace');
  });

  it('refuses a short password and a mismatch without calling the backend', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill('corta');
    expect((await screen.findByRole('alert')).textContent).toContain('al menos 12 caracteres');
    fill(GOOD, `${GOOD}-otra`);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('no coincide'));
    expect(calls.filter((c) => c.url === '/api/auth/password/reset')).toEqual([]);
  });

  it('show/hide toggles both fields', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    const first = screen.getByLabelText('Contraseña', { selector: 'input' }) as HTMLInputElement;
    expect(first.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseñas' }));
    expect(first.type).toBe('text');
    expect((screen.getByLabelText('Repetir contraseña') as HTMLInputElement).type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar contraseñas' }));
    expect(first.type).toBe('password');
  });

  it('success: posts the token (from memory) and the password, then goes to /login with the banner flag', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill(GOOD);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?reset=ok'));
    const post = calls.find((c) => c.url === '/api/auth/password/reset')!;
    expect(JSON.parse(post.init!.body as string)).toEqual({ token: TOKEN, newPassword: GOOD });
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('the link dies between loading and saving: shows the dead-link view, no redirect', async () => {
    resetReply = { status: 410, body: { code: 'LINK_EXPIRED', error: 'El enlace venció.' } };
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill(GOOD);
    expect((await screen.findByRole('alert')).textContent).toContain('El enlace venció.');
    expect(replace).not.toHaveBeenCalled();
  });

  it('a password the backend rejects stays on the form with the server message', async () => {
    resetReply = { status: 400, body: { error: 'La contraseña debe tener al menos 12 caracteres y no ser tu correo. Elegí otra.' } };
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill(GOOD);
    expect((await screen.findByRole('alert')).textContent).toContain('Elegí otra');
    expect(replace).not.toHaveBeenCalled();
  });
});
