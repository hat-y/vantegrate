// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EmailMailboxDto, ExternalCredentialDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

/** The URL is the state of the page (`?casilla=<key>`): a tiny store the router mock writes and the hook reads. */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let params = new URLSearchParams();
  return {
    set(next: string) {
      params = new URLSearchParams(next);
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => params,
    pushes: [] as string[],
  };
});
vi.mock('next/navigation', async () => {
  const React = await import('react');
  return {
    usePathname: () => '/setup',
    useRouter: () => ({
      push: (href: string) => {
        nav.pushes.push(href);
        nav.set(href.includes('?') ? href.split('?')[1] : '');
      },
      replace: (href: string) => nav.set(href.includes('?') ? href.split('?')[1] : ''),
      back: () => nav.set(''),
    }),
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
  };
});

import { EmailMailboxesPage } from '../EmailMailboxesPage';

const MIB = 1024 * 1024;
const BASE: EmailMailboxDto = {
  id: 'mb-1',
  key: 'facturas',
  name: 'Facturas de proveedores',
  purpose: 'arconte',
  ownAddress: 'compras@acme.test',
  aliasAddress: 'entrada+acme.facturas@mail.vantegrate.test',
  maxAttachments: 5,
  maxAttachmentBytes: 2 * MIB,
  platformMaxAttachments: 10,
  platformMaxAttachmentBytes: 4 * MIB,
};
const GMAIL: ExternalCredentialDto = {
  provider: 'gmail_facturas',
  label: 'Gmail de facturas',
  configured: true,
  authType: 'basic',
  username: 'compras@acme.test',
  last4: 'abcd',
};
const BEARER: ExternalCredentialDto = { provider: 'openrouter', label: 'OpenRouter', configured: true, authType: 'bearer', last4: '1234' };
const NO_USER: ExternalCredentialDto = { provider: 'sin_usuario', label: 'Sin usuario', configured: true, authType: 'basic' };

let mailbox: EmailMailboxDto;
let credentials: ExternalCredentialDto[];
let calls: { method: string; url: string; body?: string }[];
let imapReply: { status: number; body: unknown } | null;
let testReply: { status: number; body: unknown };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  mailbox = BASE;
  credentials = [GMAIL, BEARER, NO_USER];
  calls = [];
  imapReply = null;
  testReply = { status: 200, body: { ok: true } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url === '/api/arconte/settings') return json({ features: { EmailIntake: true } });
      if (url === '/api/setup/external-credentials') return json({ credentials });
      if (/\/messages$/.test(url)) return json({ messages: [] });
      if (url === '/api/setup/email-mailboxes') {
        return json({ mailboxes: [mailbox], platformMaxAttachments: 10, platformMaxAttachmentBytes: 4 * MIB });
      }
      if (url.endsWith('/imap/test')) return json(testReply.body, testReply.status);
      if (url.endsWith('/imap') && method === 'PUT') {
        if (imapReply) return json(imapReply.body, imapReply.status);
        const sent = JSON.parse(String(init?.body)) as { enabled: boolean; host?: string; port: number; folder: string; credential?: string };
        mailbox = { ...mailbox, imap: { ...sent } };
        return json(mailbox);
      }
      return new Response(null, { status: 204 });
    }),
  );
});

afterEach(() => {
  nav.set('');
  nav.pushes.length = 0;
  cleanup();
  vi.unstubAllGlobals();
});

async function openImapTab() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <EmailMailboxesPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
  fireEvent.click(await screen.findByRole('button', { name: /Leer el correo directamente/ }));
  await screen.findByRole('option', { name: 'Gmail de facturas (compras@acme.test)' });
}

const imapCalls = () => calls.filter((c) => c.url.includes('/imap'));

describe('EmailMailboxesPage · Lectura (IMAP)', () => {
  it('offers only credentials a mail session can use, by name and user, never a secret', async () => {
    await openImapTab();
    const select = screen.getByLabelText('Credencial') as HTMLSelectElement;
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Elegí una credencial',
      'Gmail de facturas (compras@acme.test)',
    ]);
    expect(screen.getByLabelText('Puerto')).toHaveProperty('value', '993');
    expect(screen.getByLabelText('Carpeta')).toHaveProperty('value', 'INBOX');
    expect(screen.getByText(/contraseña de aplicación y cargala sin espacios/)).toBeTruthy();
    expect(screen.getByText(/no se marca, mueve ni borra nada/)).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText('Sin configurar')).toBeTruthy();
  });

  it('saves only enabled, host, port, folder and the credential key', async () => {
    await openImapTab();
    fireEvent.click(screen.getByRole('switch', { name: 'Leer el correo directamente' }));
    fireEvent.change(screen.getByLabelText('Credencial'), { target: { value: 'gmail_facturas' } });
    fireEvent.change(screen.getByLabelText('Servidor'), { target: { value: ' imap.gmail.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('Cambios guardados.')).toBeTruthy();
    const put = imapCalls().find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('/api/setup/email-mailboxes/mb-1/imap');
    expect(JSON.parse(put.body!)).toEqual({
      enabled: true,
      host: 'imap.gmail.com',
      port: 993,
      folder: 'INBOX',
      credential: 'gmail_facturas',
    });
    expect(put.body).not.toMatch(/secret|password|contraseña/i);
    expect(within(screen.getByRole('dialog')).getByText('Activa')).toBeTruthy();
    expect(screen.getByText('Sin errores')).toBeTruthy();
  });

  it('refuses to enable without server and credential, before calling the backend', async () => {
    await openImapTab();
    fireEvent.click(screen.getByRole('switch', { name: 'Leer el correo directamente' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('El servidor es obligatorio para activar la lectura.')).toBeTruthy();
    expect(screen.getByText('Elegí la credencial para activar la lectura.')).toBeTruthy();
    expect(imapCalls().some((c) => c.method === 'PUT')).toBe(false);
  });

  it('shows the server errors next to the fields they name', async () => {
    imapReply = {
      status: 422,
      body: {
        code: 'VALIDATION_ERROR',
        errors: [
          { pointer: '/host', detail: 'Ese servidor no es una dirección pública: usá el nombre o la IP pública del servidor de correo.' },
          { pointer: '/credential', detail: 'No hay una credencial de tipo «basic» con usuario con ese identificador en Credenciales externas.' },
        ],
      },
    };
    await openImapTab();
    fireEvent.click(screen.getByRole('switch', { name: 'Leer el correo directamente' }));
    fireEvent.change(screen.getByLabelText('Credencial'), { target: { value: 'gmail_facturas' } });
    fireEvent.change(screen.getByLabelText('Servidor'), { target: { value: '10.0.0.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    const host = await screen.findByText(/Ese servidor no es una dirección pública/);
    expect(host.id).toBe(screen.getByLabelText('Servidor').getAttribute('id') + '-error');
    expect(screen.getByLabelText('Servidor').getAttribute('aria-invalid')).toBe('true');
    const cred = screen.getByText(/No hay una credencial de tipo «basic»/);
    expect(cred.id).toBe(screen.getByLabelText('Credencial').getAttribute('id') + '-error');
  });

  it('shows the state of the saved reading: last check and last error', async () => {
    mailbox = {
      ...BASE,
      imap: {
        enabled: true,
        host: 'imap.gmail.com',
        port: 993,
        folder: 'INBOX',
        credential: 'gmail_facturas',
        lastPolledAt: new Date(Date.UTC(2026, 5, 12, 15, 30)).toISOString(),
        lastError: 'No se pudo iniciar sesión.',
      },
    };
    await openImapTab();
    const panel = screen.getByRole('dialog');
    expect(within(panel).getByText('Con error')).toBeTruthy();
    expect(screen.getByText('12/06/2026, 12:30')).toBeTruthy();
    expect(screen.getByText('No se pudo iniciar sesión.')).toBeTruthy();
  });

  it('tests the saved connection and announces success', async () => {
    mailbox = { ...BASE, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail_facturas' } };
    await openImapTab();
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    const ok = await screen.findByText(/Conexión correcta/);
    expect(ok.getAttribute('role')).toBe('status');
    expect(ok.closest('[aria-live="polite"]')).toBeTruthy();
    const post = imapCalls().find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/setup/email-mailboxes/mb-1/imap/test');
    expect(post.body).toBeUndefined();
  });

  it('announces the backend failure of the test as an alert', async () => {
    testReply = { status: 502, body: { code: 'EMAIL_IMAP_TEST_FAILED', message: 'No se pudo iniciar sesión: revisá el usuario y la contraseña.' } };
    mailbox = { ...BASE, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail_facturas' } };
    await openImapTab();
    fireEvent.click(screen.getByRole('button', { name: 'Probar conexión' }));
    const alert = await screen.findByText('No se pudo conectar. No se pudo iniciar sesión: revisá el usuario y la contraseña.');
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('cannot test before saving a server and credential, nor with unsaved changes', async () => {
    await openImapTab();
    expect((screen.getByRole('button', { name: 'Probar conexión' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Servidor'), { target: { value: 'imap.gmail.com' } });
    expect((screen.getByRole('button', { name: 'Probar conexión' }) as HTMLButtonElement).disabled).toBe(true);
    expect(imapCalls().some((c) => c.method === 'POST')).toBe(false);
  });

  it('asks before closing the window with unsaved changes', async () => {
    await openImapTab();
    fireEvent.change(screen.getByLabelText('Carpeta'), { target: { value: 'Facturas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('button', { name: 'Seguir editando' })).toBeTruthy();
    expect(imapCalls()).toHaveLength(0);
  });

  it('with no usable credential, asks to create one first and disables the form', async () => {
    credentials = [BEARER, NO_USER];
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <EmailMailboxesPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
    fireEvent.click(await screen.findByRole('button', { name: /Leer el correo directamente/ }));
    expect(await screen.findByRole('heading', { name: 'Primero creá una credencial' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /Ir a Credenciales externas/ }).getAttribute('href'),
    ).toBe('/setup/administracion/credenciales-externas');
    await waitFor(() => expect((screen.getByLabelText('Credencial') as HTMLSelectElement).disabled).toBe(true));
    expect(screen.getByLabelText('Servidor').matches(':disabled')).toBe(true);
    expect(screen.getByLabelText('Carpeta').matches(':disabled')).toBe(true);
    expect(screen.getByRole('switch', { name: 'Leer el correo directamente' }).matches(':disabled')).toBe(true);
    expect((screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(true);
    expect(imapCalls()).toHaveLength(0);
  });
  it('orders the tab: status, note, switch, credential and fields, then the actions', async () => {
    await openImapTab();
    const panel = screen.getByRole('dialog');
    const nodes = [
      within(panel).getByText('Última revisión'),
      within(panel).getByText(/Tu casilla no se\s+modifica/),
      within(panel).getByRole('switch', { name: 'Leer el correo directamente' }),
      within(panel).getByLabelText('Credencial'),
      within(panel).getByLabelText('Servidor'),
      within(panel).getByLabelText('Puerto'),
      within(panel).getByLabelText('Carpeta'),
      within(panel).getByRole('button', { name: 'Guardar cambios' }),
    ];
    for (let i = 1; i < nodes.length; i++) {
      expect(nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('with no credential, the empty state comes before the fields', async () => {
    credentials = [BEARER, NO_USER];
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <EmailMailboxesPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
    fireEvent.click(await screen.findByRole('button', { name: /Leer el correo directamente/ }));
    const empty = await screen.findByRole('heading', { name: 'Primero creá una credencial' });
    expect(
      empty.compareDocumentPosition(screen.getByLabelText('Servidor')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Leer el correo directamente' }).compareDocumentPosition(empty) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
