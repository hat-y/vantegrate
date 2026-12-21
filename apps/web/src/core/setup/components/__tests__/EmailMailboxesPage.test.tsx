// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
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
const CEILING = { platformMaxAttachments: 10, platformMaxAttachmentBytes: 4 * MIB };

const FACTURAS: EmailMailboxDto = {
  id: 'mb-1',
  key: 'facturas',
  name: 'Facturas de proveedores',
  purpose: 'arconte',
  ownAddress: 'compras@acme.test',
  aliasAddress: 'entrada+acme.facturas@mail.vantegrate.test',
  maxAttachments: 5,
  maxAttachmentBytes: 2 * MIB,
  ...CEILING,
};
const REMITOS: EmailMailboxDto = {
  ...FACTURAS,
  id: 'mb-2',
  key: 'remitos',
  name: 'Remitos',
  ownAddress: undefined,
  aliasAddress: 'entrada+acme.remitos@mail.vantegrate.test',
};

const CREATED_MAIL: EmailMessageDto = {
  id: 'm-1',
  receivedAt: '2026-06-12T15:30:00Z',
  messageId: '<a@x>',
  from: 'proveedor@sur.test',
  subject: 'Factura 0001-00001234',
  result: 'created',
  documentsCreated: 2,
  discarded: [{ code: 'ARCONTE_FILE_TOO_LARGE', attachmentIndex: 2 }],
};
const CONFIRMATION_MAIL: EmailMessageDto = {
  id: 'm-2',
  receivedAt: '2026-06-12T16:00:00Z',
  messageId: '<b@x>',
  from: 'forwarding-noreply@google.com',
  subject: 'Confirmación de reenvío (#123456)',
  result: 'ignored',
  reason: 'FORWARDING_CONFIRMATION',
  documentsCreated: 0,
  discarded: [],
  confirmationCode: '123456',
};

let mailboxes: EmailMailboxDto[];
let messages: Record<string, EmailMessageDto[]>;
let emailIntake: boolean;
let calls: { method: string; url: string; body?: string }[];
let writeReply: { status: number; body: unknown } | null;
let listStatus: number;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  mailboxes = [];
  messages = {};
  emailIntake = true;
  calls = [];
  writeReply = null;
  listStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url === '/api/arconte/settings') return json({ features: { EmailIntake: emailIntake } });
      const messagesMatch = /^\/api\/setup\/email-mailboxes\/([^/]+)\/messages$/.exec(url);
      if (messagesMatch) return json({ messages: messages[messagesMatch[1]] ?? [] });
      if (url === '/api/setup/email-mailboxes' && method === 'GET') {
        return listStatus === 200
          ? json({ mailboxes, ...CEILING })
          : json({ code: 'X', message: 'boom' }, listStatus);
      }
      if (writeReply && method !== 'GET') return json(writeReply.body, writeReply.status);
      if (url === '/api/setup/email-mailboxes' && method === 'POST') {
        const sent = JSON.parse(String(init?.body)) as { key: string; name: string; purpose: string };
        const created: EmailMailboxDto = {
          ...sent,
          id: 'mb-new',
          aliasAddress: `entrada+acme.${sent.key}@mail.vantegrate.test`,
          maxAttachments: 10,
          maxAttachmentBytes: 4 * MIB,
          ...CEILING,
        };
        mailboxes = [...mailboxes, created];
        return json(created, 201);
      }
      const id = decodeURIComponent(url.split('/').pop() ?? '');
      if (method === 'PUT') {
        const sent = JSON.parse(String(init?.body)) as Partial<EmailMailboxDto>;
        const prev = mailboxes.find((m) => m.id === id)!;
        const saved = { ...prev, ...sent, ownAddress: sent.ownAddress } as EmailMailboxDto;
        mailboxes = mailboxes.map((m) => (m.id === id ? saved : m));
        return json(saved);
      }
      mailboxes = mailboxes.filter((m) => m.id !== id);
      return new Response(null, { status: 204 });
    }),
  );
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(() => {
  nav.set('');
  nav.pushes.length = 0;
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <EmailMailboxesPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const FACTURAS_ALIAS = 'entrada+acme.facturas@mail.vantegrate.test';
const openDetail = async (name: RegExp | string = 'Facturas de proveedores') =>
  fireEvent.click(await screen.findByRole('button', { name: `Abrir casilla ${name}` }));

describe('EmailMailboxesPage', () => {
  it('shows an empty state and creates the first mailbox with key, name and the Arconte destination', async () => {
    renderPage();
    expect(await screen.findByText('Todavía no hay casillas de correo')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Facturas Sur' } });
    expect((within(dialog).getByLabelText('Clave') as HTMLInputElement).value).toBe('facturas-sur');
    expect((within(dialog).getByLabelText('Destino') as HTMLSelectElement).value).toBe('arconte');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));

    expect(await within(await screen.findByRole('region', { name: 'Estado de la casilla' })).findByText('entrada+acme.facturas-sur@mail.vantegrate.test')).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST');
    expect(JSON.parse(post!.body!)).toEqual({ key: 'facturas-sur', name: 'Facturas Sur', purpose: 'arconte' });
  });

  it('sends the own address when given and refuses one that is not an email', async () => {
    renderPage();
    await screen.findByText('Todavía no hay casillas de correo');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Compras' } });
    fireEvent.change(within(dialog).getByLabelText('Dirección propia (opcional)'), { target: { value: 'sin-arroba' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    expect(await within(dialog).findByText('No es una dirección de correo válida.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText('Dirección propia (opcional)'), { target: { value: 'compras@acme.test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    await screen.findByRole('region', { name: 'Estado de la casilla' });
    expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body!)).toEqual({
      key: 'compras',
      name: 'Compras',
      purpose: 'arconte',
      ownAddress: 'compras@acme.test',
    });
  });

  it('rejects an invalid key before calling the server', async () => {
    renderPage();
    await screen.findByText('Todavía no hay casillas de correo');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Compras' } });
    fireEvent.change(within(dialog).getByLabelText('Clave'), { target: { value: 'Con Espacios' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    expect(await within(dialog).findByText(/Usá minúsculas, números o guiones/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows «clave ya usada» next to the key field', async () => {
    writeReply = { status: 409, body: { code: 'EMAIL_MAILBOX_KEY_TAKEN', message: 'Ya hay una casilla con esa clave' } };
    renderPage();
    await screen.findByText('Todavía no hay casillas de correo');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Compras' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    const msg = await within(dialog).findByText('Ya tenés una casilla con esa clave. Elegí otra.');
    expect(msg.id).toBe(within(dialog).getByLabelText('Clave').getAttribute('id') + '-error');
  });

  it('shows server field errors of the creation next to their fields', async () => {
    writeReply = {
      status: 422,
      body: { code: 'VALIDATION_ERROR', errors: [{ pointer: '/ownAddress', detail: 'Esa dirección es de la plataforma.' }] },
    };
    renderPage();
    await screen.findByText('Todavía no hay casillas de correo');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Compras' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    const msg = await within(dialog).findByText('Esa dirección es de la plataforma.');
    expect(msg.id).toBe(within(dialog).getByLabelText('Dirección propia (opcional)').getAttribute('id') + '-error');
  });

  it('lists the mailboxes in a table with name, address, destination and how they receive mail', async () => {
    mailboxes = [
      { ...FACTURAS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail' } },
      { ...REMITOS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail', lastError: 'No se pudo iniciar sesión.' } },
      { ...FACTURAS, id: 'mb-3', name: 'Compras', key: 'compras', aliasAddress: 'entrada+acme.compras@mail.vantegrate.test' },
    ];
    renderPage();
    const table = await screen.findByRole('table', { name: 'Casillas de correo' });
    for (const h of ['Nombre', 'Dirección', 'Destino', 'Estado']) {
      expect(within(table).getByRole('columnheader', { name: h })).toBeTruthy();
    }
    expect(within(table).getByText(FACTURAS_ALIAS)).toBeTruthy();
    expect(within(table).getByText('Activa')).toBeTruthy();
    expect(within(table).getByText('Con error')).toBeTruthy();
    expect(within(table).getByText('Solo reenvío')).toBeTruthy();
    expect(within(table).getAllByText('Arconte')).toHaveLength(3);
    expect(within(table).getByText(FACTURAS_ALIAS).getAttribute('title')).toBe(FACTURAS_ALIAS);
  });

  it('under the list badge says how the IMAP reading goes: last check, or the error, and nothing for forward-only', async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    mailboxes = [
      { ...FACTURAS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail', lastPolledAt: minutesAgo(1) } },
      { ...REMITOS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail', lastPolledAt: minutesAgo(2), lastError: 'No se pudo iniciar sesión.' } },
      { ...FACTURAS, id: 'mb-3', name: 'Compras', key: 'compras', aliasAddress: 'entrada+acme.compras@mail.vantegrate.test' },
    ];
    renderPage();
    const table = await screen.findByRole('table', { name: 'Casillas de correo' });
    expect(within(table).getByText('Lectura IMAP · revisó hace 1 min')).toBeTruthy();
    expect(within(table).getByText('No se pudo iniciar sesión · revisó hace 2 min')).toBeTruthy();
    expect(within(table).queryAllByText(/revisó hace/)).toHaveLength(2);
  });

  it('shows the reception badge next to the title of the detail', async () => {
    mailboxes = [
      { ...FACTURAS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail' } },
      { ...REMITOS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail', lastError: 'No se pudo iniciar sesión.' } },
      { ...FACTURAS, id: 'mb-3', name: 'Compras', key: 'compras', aliasAddress: 'entrada+acme.compras@mail.vantegrate.test' },
    ];
    renderPage();
    for (const [name, badge] of [['Facturas de proveedores', 'Activa'], ['Remitos', 'Con error'], ['Compras', 'Solo reenvío']]) {
      await openDetail(name);
      const title = await screen.findByRole('heading', { level: 1, name });
      expect(within(title.parentElement!).getByText(badge)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Volver a casillas' }));
      await screen.findByRole('table', { name: 'Casillas de correo' });
    }
  });

  it('folds the status details behind «Ver estado» (used on narrow screens) while the address stays in view', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    const status = await screen.findByRole('region', { name: 'Estado de la casilla' });
    const toggle = within(status).getByRole('button', { name: 'Ver estado' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(status).getByText(FACTURAS_ALIAS)).toBeTruthy();
    fireEvent.click(toggle);
    const open = within(status).getByRole('button', { name: 'Ocultar estado' });
    expect(open.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(open);
    expect(within(status).getByRole('button', { name: 'Ver estado' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('on a phone moves «Eliminar casilla» to the bottom of «Límites» and still confirms before deleting', async () => {
    class FakeResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    mailboxes = [FACTURAS];
    renderPage();
    await screen.findByTestId('data-table-cards');
    await openDetail();
    await screen.findByRole('heading', { level: 1, name: 'Facturas de proveedores' });
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites' }));
    const limits = screen.getByRole('tabpanel', { name: /Límites/ });
    expect(screen.getAllByRole('button', { name: 'Eliminar casilla', hidden: true })).toHaveLength(1);
    fireEvent.click(within(limits).getByRole('button', { name: 'Eliminar casilla' }));
    const dialog = await screen.findByRole('dialog');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Casilla eliminada.')).toBeTruthy();
    width.mockRestore();
  });

  it('opens the detail from the name and from the whole row, and goes back to the list', async () => {
    mailboxes = [FACTURAS, REMITOS];
    renderPage();
    const table = await screen.findByRole('table', { name: 'Casillas de correo' });
    fireEvent.click(within(table).getByText('entrada+acme.remitos@mail.vantegrate.test'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Remitos' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Volver a casillas' }));
    expect(await screen.findByRole('table', { name: 'Casillas de correo' })).toBeTruthy();
    await openDetail();
    expect(await screen.findByRole('heading', { level: 1, name: 'Facturas de proveedores' })).toBeTruthy();
  });

  it('renders cards instead of a table on a phone and opens the detail from a card', async () => {
    class FakeResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    mailboxes = [
      { ...FACTURAS, imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail' } },
    ];
    renderPage();
    expect(await screen.findByTestId('data-table-cards')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('Activa')).toBeTruthy();
    expect(screen.getByText(FACTURAS_ALIAS)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Facturas de proveedores' })).toBeTruthy();
    width.mockRestore();
  });

  it('shows the status of the mailbox: address with copy, destination, reception, last mail', async () => {
    mailboxes = [FACTURAS, REMITOS];
    messages = { 'mb-1': [CONFIRMATION_MAIL, CREATED_MAIL] };
    renderPage();
    await openDetail();
    const status = await screen.findByRole('region', { name: 'Estado de la casilla' });
    expect(within(status).getByText(FACTURAS_ALIAS)).toBeTruthy();
    expect(within(status).getByText('Solo reenvío')).toBeTruthy();
    expect(await within(status).findByText('forwarding-noreply@google.com')).toBeTruthy();
    expect(within(status).getByText(/12\/06\/2026.*13:00/)).toBeTruthy();

    fireEvent.click(within(status).getByRole('button', { name: /Copiar la dirección de Facturas de proveedores/ }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(FACTURAS_ALIAS));
    expect(await within(status).findByRole('button', { name: 'Dirección copiada' })).toBeTruthy();
  });

  it('«Ingreso a Arconte» is one clickable row that links to the Arconte channels', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    const row = await screen.findByRole('link', {
      name: 'Ingreso a Arconte: activado. Cambiarlo en Arconte, Canales',
    });
    expect(row.getAttribute('href')).toBe('/setup/arconte/canales');
    expect(within(row).getByText('Activado')).toBeTruthy();
  });

  it('warns that nothing enters Arconte while the intake is off', async () => {
    emailIntake = false;
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    const row = await screen.findByRole('link', {
      name: 'Ingreso a Arconte: apagado. Cambiarlo en Arconte, Canales',
    });
    expect(within(row).getByText('Apagado')).toBeTruthy();
    expect(within(row).getByText(/ningún adjunto entra a Arconte/)).toBeTruthy();
  });

  it('lists the latest mails with their result and reveals a forwarding code only on «Ver código»', async () => {
    mailboxes = [FACTURAS];
    messages = { 'mb-1': [CONFIRMATION_MAIL, CREATED_MAIL] };
    renderPage();
    await openDetail();
    const table = await screen.findByRole('table', { name: 'Últimos correos recibidos' });
    expect(within(table).getByText('Factura 0001-00001234')).toBeTruthy();
    expect(within(table).getByText('2 documentos enviados a Arconte')).toBeTruthy();
    expect(within(table).getByText('1 adjunto descartado: archivo demasiado grande.')).toBeTruthy();
    expect(within(table).getByText('Confirmación de reenvío: no va a Arconte')).toBeTruthy();
    expect(within(table).queryByText('123456')).toBeNull();

    fireEvent.click(within(table).getByRole('button', { name: 'Ver código' }));
    expect(within(table).getByText('123456')).toBeTruthy();
    expect(within(table).queryByRole('button', { name: 'Ver código' })).toBeNull();
  });

  it('renders the latest mails as cards on a phone, with «Ver código»', async () => {
    class FakeResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    mailboxes = [FACTURAS];
    messages = { 'mb-1': [CONFIRMATION_MAIL, CREATED_MAIL] };
    renderPage();
    await screen.findByTestId('data-table-cards');
    fireEvent.click(screen.getByRole('button', { name: 'Abrir casilla Facturas de proveedores' }));
    expect(await screen.findByText('Factura 0001-00001234')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Últimos correos recibidos' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ver código' }));
    expect(screen.getByText('123456')).toBeTruthy();
    width.mockRestore();
  });

  it('explains how to forward, with the alias of the mailbox', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('tab', { name: 'Cómo reenviar' }));
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText(FACTURAS_ALIAS)).toBeTruthy();
    expect(within(panel).getByText(/Ver código/)).toBeTruthy();
  });

  it('refuses limits above the platform ceilings and does not save', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites' }));
    fireEvent.change(screen.getByLabelText('Adjuntos por correo'), { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('Tamaño por adjunto (MB)'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findAllByText(/el techo de la plataforma/)).toHaveLength(2);
    expect(screen.getByText('Tiene que estar entre 1 y 10 (el techo de la plataforma).')).toBeTruthy();
    expect(screen.getByText('Tiene que estar entre 0,01 y 4 (el techo de la plataforma).')).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(screen.getByLabelText('Adjuntos por correo').getAttribute('aria-invalid')).toBe('true');
  });

  it('refuses an own address that is not an email', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites' }));
    fireEvent.change(screen.getByLabelText('Tu dirección de correo (opcional)'), { target: { value: 'sin-arroba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No es una dirección de correo válida.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('saves valid limits as a full replacement, in bytes, clearing an emptied address', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites' }));
    fireEvent.change(screen.getByLabelText('Adjuntos por correo'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Tamaño por adjunto (MB)'), { target: { value: '1,5' } });
    fireEvent.change(screen.getByLabelText('Tu dirección de correo (opcional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    expect(await screen.findByText('Cambios guardados.')).toBeTruthy();
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.url).toBe('/api/setup/email-mailboxes/mb-1');
    expect(JSON.parse(put!.body!)).toEqual({
      name: 'Facturas de proveedores',
      purpose: 'arconte',
      maxAttachments: 8,
      maxAttachmentBytes: 1.5 * MIB,
    });
  });

  it('marks the «Límites» tab while it holds unsaved changes and clears the mark after saving', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    const tab = await screen.findByRole('tab', { name: 'Límites' });
    expect(within(tab).queryByText(/con cambios sin guardar/)).toBeNull();
    fireEvent.click(tab);
    fireEvent.change(screen.getByLabelText('Adjuntos por correo'), { target: { value: '8' } });
    expect(within(screen.getByRole('tab', { name: /Límites/ })).getByText(/con cambios sin guardar/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Cambios guardados.');
    await waitFor(() =>
      expect(within(screen.getByRole('tab', { name: /Límites/ })).queryByText(/con cambios sin guardar/)).toBeNull(),
    );
  });

  it('shows the server problem next to the field it names', async () => {
    mailboxes = [FACTURAS];
    writeReply = {
      status: 422,
      body: { code: 'VALIDATION_ERROR', errors: [{ pointer: '/ownAddress', detail: 'No puede ser una dirección de la casilla global de la plataforma.' }] },
    };
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No puede ser una dirección de la casilla global de la plataforma.')).toBeTruthy();
  });

  it('deletes a mailbox only after confirming and returns to the list', async () => {
    mailboxes = [FACTURAS, REMITOS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar casilla' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Los documentos que ya entraron a Arconte se conservan/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Casilla eliminada.')).toBeTruthy();
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/setup/email-mailboxes/mb-1');
    const table = await screen.findByRole('table', { name: 'Casillas de correo' });
    expect(within(table).queryByText('Facturas de proveedores')).toBeNull();
    expect(within(table).getByText('Remitos')).toBeTruthy();
  });

  it('cancelling the confirmation deletes nothing', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    await openDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar casilla' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Facturas de proveedores' })).toBeTruthy();
  });

  it('tells the user without the grant to ask for access, and offers a retry on other errors', async () => {
    listStatus = 403;
    const first = renderPage();
    expect(await screen.findByText(/No tenés permiso para administrar las casillas de correo/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Nueva casilla' })).toBeNull();
    first.unmount();

    listStatus = 500;
    renderPage();
    expect(await screen.findByText('No se pudieron cargar las casillas.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });
});
