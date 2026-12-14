// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ForgotPasswordForm } from '../ForgotPasswordForm';

vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
}));

const SENT =
  'Si el correo está registrado, te enviamos un enlace para elegir una contraseña nueva. El enlace vence en 1 hora y sirve una sola vez.';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubForgot(status: number) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function ask(email: string) {
  fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviarme el enlace' }));
}

describe('/olvide-contrasena', () => {
  it('posts the email to the public BFF and shows the uniform message', async () => {
    const fetchMock = stubForgot(202);
    render(<ForgotPasswordForm />);
    ask(' ana@sapsa.com ');
    expect((await screen.findByRole('status')).textContent).toBe(SENT);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/password/forgot');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ email: 'ana@sapsa.com' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Revisá tu correo');
    expect(screen.getByText(/Revisá spam o correo no deseado/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Volver a iniciar sesión' }).getAttribute('href')).toBe('/login');
  });

  it('shows the very same message for any email (the BFF answers alike)', async () => {
    stubForgot(202);
    const first = render(<ForgotPasswordForm />);
    ask('existe@sapsa.com');
    const known = (await screen.findByRole('status')).textContent;
    first.unmount();
    render(<ForgotPasswordForm />);
    ask('no-existe@sapsa.com');
    expect((await screen.findByRole('status')).textContent).toBe(known);
  });

  it('429 asks to wait and does not claim the mail was sent', async () => {
    stubForgot(429);
    render(<ForgotPasswordForm />);
    ask('ana@sapsa.com');
    expect((await screen.findByRole('alert')).textContent).toContain('Esperá unos minutos');
    expect(screen.queryByText(SENT)).toBeNull();
    expect(screen.getByLabelText('Correo electrónico')).toBeTruthy();
  });

  it('a network failure is reported, not hidden behind the uniform message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    render(<ForgotPasswordForm />);
    ask('ana@sapsa.com');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Error de conexión'));
    expect(screen.queryByText(SENT)).toBeNull();
  });
});
