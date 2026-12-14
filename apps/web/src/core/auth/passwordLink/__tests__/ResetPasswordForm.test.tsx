// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
}));

import { ResetPasswordForm } from '../ResetPasswordForm';

const TOKEN = 'tok_SECRET-123';
const GOOD = 'Una-clave-bien-larga-1';
const MEDIA_8 = 'Zq7!mK2p';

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

const saveButton = () => screen.getByRole('button', { name: 'Guardar contraseña' }) as HTMLButtonElement;

function type(password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText(/^Contraseña( nueva)?$/, { selector: 'input' }), {
    target: { value: password },
  });
  fireEvent.change(screen.getByLabelText('Repetí la contraseña'), { target: { value: confirm } });
}

function fill(password: string, confirm = password) {
  type(password, confirm);
  fireEvent.click(saveButton());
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
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Este enlace ya no sirve');
    expect(screen.queryByLabelText('Repetí la contraseña')).toBeNull();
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

  it('shows the masked account, and the client of the host', async () => {
    vi.stubGlobal('location', { ...window.location, host: 'bravik.vantegrate.com', href: window.location.href, search: window.location.search });
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    expect(screen.getByText('a***@x.test')).toBeTruthy();
    expect(screen.getByText(/Cuenta de/).textContent).toContain('Ana · Cuenta de Bravik · bravik.vantegrate.com');
    vi.unstubAllGlobals();
  });

  it('keeps «Guardar contraseña» disabled below Media and on a mismatch, with a meter that follows the level', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    const meter = () => screen.getByRole('meter');
    expect(meter().getAttribute('aria-valuetext')).toBe('Sin contraseña');
    expect(saveButton().disabled).toBe(true);

    type('corta');
    expect(meter().getAttribute('aria-valuetext')).toBe('Muy débil');
    expect(screen.getByText(/Faltan 3 caracteres para llegar al mínimo de 8/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);

    type('12345678');
    expect(meter().getAttribute('aria-valuenow')).toBe('0');
    expect(screen.getByText(/es muy común/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);

    type(MEDIA_8, `${MEDIA_8}x`);
    expect(meter().getAttribute('aria-valuetext')).toBe('Media');
    expect(screen.getByRole('alert').textContent).toBe('Las contraseñas no coinciden.');
    expect(saveButton().disabled).toBe(true);

    type(MEDIA_8);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    type('Casa verde luna azul');
    expect(meter().getAttribute('aria-valuetext')).toBe('Muy fuerte');
    expect(calls.filter((c) => c.url === '/api/auth/password/reset')).toEqual([]);
  });

  it('show/hide toggles each field on its own', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    const first = screen.getByLabelText('Contraseña', { selector: 'input' }) as HTMLInputElement;
    const second = screen.getByLabelText('Repetí la contraseña') as HTMLInputElement;
    expect(first.type).toBe('password');
    fireEvent.click(screen.getAllByRole('button', { name: 'Mostrar contraseña' })[0]);
    expect(first.type).toBe('text');
    expect(second.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar contraseña' }));
    expect(first.type).toBe('password');
  });

  it('success: posts the token (from memory) and the password, then goes to /login with the banner flag', async () => {
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill(MEDIA_8);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?reset=ok'));
    const post = calls.find((c) => c.url === '/api/auth/password/reset')!;
    expect(JSON.parse(post.init!.body as string)).toEqual({ token: TOKEN, newPassword: MEDIA_8 });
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
    resetReply = {
      status: 400,
      body: { error: 'La contraseña es demasiado débil. Elegí una más larga o variada.', code: 'PASSWORD_TOO_WEAK', level: 1, hints: ['add_length'] },
    };
    render(<ResetPasswordForm />);
    await screen.findByRole('heading', { name: 'Creá tu contraseña' });
    fill(GOOD);
    expect((await screen.findByRole('alert')).textContent).toContain('demasiado débil');
    expect(replace).not.toHaveBeenCalled();
  });
});
