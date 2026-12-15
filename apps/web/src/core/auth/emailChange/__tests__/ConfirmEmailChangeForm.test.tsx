// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { alt: string; src: string }) => <img alt={p.alt} src={p.src} />,
}));

import { ConfirmEmailChangeForm } from '../ConfirmEmailChangeForm';

const TOKEN = 'tok_SECRET-123';

type Reply = { status: number; body: unknown };
let infoReply: Reply;
let confirmReply: Reply;
let calls: { url: string; init?: RequestInit }[];

const res = (r: Reply) =>
  new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  infoReply = { status: 200, body: { displayName: 'Ana', newEmail: 'nueva@x.test', expiresAt: 'x' } };
  confirmReply = { status: 200, body: { success: true } };
  window.history.replaceState(null, '', `/confirmar-email?token=${TOKEN}`);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.startsWith('/api/auth/email-change/token/') ? res(infoReply) : res(confirmReply);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const confirmButton = () => screen.getByRole('button', { name: 'Confirmar mi nuevo correo' });

describe('/confirmar-email', () => {
  it('shows the address to confirm, spends nothing on load and removes the token from the address', async () => {
    render(<ConfirmEmailChangeForm />);
    expect(await screen.findByRole('heading', { name: 'Confirmá tu nuevo correo' })).toBeTruthy();
    expect(screen.getByText('nueva@x.test')).toBeTruthy();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/auth/email-change/token/${TOKEN}`);
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain(TOKEN);
  });

  it('confirming posts the token once and says to log in again with the new email', async () => {
    render(<ConfirmEmailChangeForm />);
    await screen.findByRole('heading', { name: 'Confirmá tu nuevo correo' });
    fireEvent.click(confirmButton());
    expect(await screen.findByRole('heading', { name: 'Listo, confirmamos tu correo' })).toBeTruthy();
    const post = calls.find((c) => c.url === '/api/auth/email-change/confirm');
    expect(post?.init?.method).toBe('POST');
    expect(JSON.parse(String(post?.init?.body))).toEqual({ token: TOKEN });
    expect(calls.filter((c) => c.url === '/api/auth/email-change/confirm')).toHaveLength(1);
    expect((screen.getByRole('link', { name: 'Iniciar sesión' }) as HTMLAnchorElement).getAttribute('href')).toBe(
      '/login',
    );
  });

  it.each([
    [410, 'LINK_EXPIRED', 'El enlace venció.'],
    [410, 'LINK_INVALID', 'El enlace no es válido o ya se usó.'],
  ])('a %i %s link on load says it no longer works', async (status, code, text) => {
    infoReply = { status, body: { code } };
    render(<ConfirmEmailChangeForm />);
    expect(await screen.findByRole('heading', { name: 'Este enlace ya no sirve' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(text);
    expect(screen.queryByRole('button', { name: 'Confirmar mi nuevo correo' })).toBeNull();
  });

  it('without a token it is an invalid link and nothing is asked of the backend', async () => {
    window.history.replaceState(null, '', '/confirmar-email');
    render(<ConfirmEmailChangeForm />);
    expect(await screen.findByRole('heading', { name: 'Este enlace ya no sirve' })).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('an address taken meanwhile is explained and a server failure keeps the button to retry', async () => {
    render(<ConfirmEmailChangeForm />);
    await screen.findByRole('heading', { name: 'Confirmá tu nuevo correo' });
    confirmReply = { status: 500, body: {} };
    fireEvent.click(confirmButton());
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos confirmar el correo');
    confirmReply = { status: 409, body: { code: 'EMAIL_IN_USE' } };
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('ya lo usa otra persona'));
  });

  it('a backend that cannot be reached is a retryable error, not a dead link', async () => {
    infoReply = { status: 502, body: {} };
    render(<ConfirmEmailChangeForm />);
    expect(await screen.findByRole('heading', { name: 'No pudimos comprobar el enlace' })).toBeTruthy();
  });
});
