// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/setup' }));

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

    expect(await screen.findByText('entrada+acme.facturas-sur@mail.vantegrate.test')).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST');
    expect(JSON.parse(post!.body!)).toEqual({ key: 'facturas-sur', name: 'Facturas Sur', purpose: 'arconte' });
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

  it('says so when the key is already taken', async () => {
    writeReply = { status: 409, body: { code: 'EMAIL_MAILBOX_KEY_TAKEN', message: 'Ya hay una casilla con esa clave' } };
    renderPage();
    await screen.findByText('Todavía no hay casillas de correo');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva casilla' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Compras' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear casilla' }));
    expect(await within(dialog).findByText('Ya tenés una casilla con esa clave. Elegí otra.')).toBeTruthy();
  });

  it('shows the status row of the selected mailbox: Arconte intake, alias with copy, last mail', async () => {
    mailboxes = [FACTURAS, REMITOS];
    messages = { 'mb-1': [CONFIRMATION_MAIL, CREATED_MAIL] };
    renderPage();
    expect(await screen.findByText('entrada+acme.facturas@mail.vantegrate.test')).toBeTruthy();
    expect(await screen.findByText('Activado')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Configurar en Arconte' }).getAttribute('href')).toBe(
      '/setup/arconte/canales',
    );
    const lastCard = screen.getByRole('heading', { name: 'Último correo' }).closest('section')!;
    expect(await within(lastCard).findByText('forwarding-noreply@google.com')).toBeTruthy();
    expect(within(lastCard).getByText(/12\/06\/2026.*13:00/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Copiar' }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('entrada+acme.facturas@mail.vantegrate.test'),
    );
    expect(await screen.findByRole('button', { name: 'Copiada' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Remitos/ }));
    expect(await screen.findByText('entrada+acme.remitos@mail.vantegrate.test')).toBeTruthy();
    expect(await screen.findByText('Todavía no llegó ningún correo.')).toBeTruthy();
  });

  it('warns that nothing enters Arconte while the intake is off', async () => {
    emailIntake = false;
    mailboxes = [FACTURAS];
    renderPage();
    expect(await screen.findByText('Apagado')).toBeTruthy();
    expect(screen.getByText(/ningún adjunto entra a Arconte/)).toBeTruthy();
  });

  it('lists the latest mails with their result and reveals a forwarding code only on «Ver código»', async () => {
    mailboxes = [FACTURAS];
    messages = { 'mb-1': [CONFIRMATION_MAIL, CREATED_MAIL] };
    renderPage();
    const list = await screen.findByRole('list', { name: 'Últimos correos recibidos' });
    expect(within(list).getByText('Factura 0001-00001234')).toBeTruthy();
    expect(within(list).getByText('2 documentos enviados a Arconte')).toBeTruthy();
    expect(within(list).getByText('1 adjunto descartado: archivo demasiado grande.')).toBeTruthy();
    expect(within(list).getByText('Confirmación de reenvío: no va a Arconte')).toBeTruthy();
    expect(within(list).queryByText('123456')).toBeNull();

    fireEvent.click(within(list).getByRole('button', { name: 'Ver código' }));
    expect(within(list).getByText('123456')).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Ver código' })).toBeNull();
  });

  it('explains how to forward, with the alias of the mailbox', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Cómo reenviar' }));
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('entrada+acme.facturas@mail.vantegrate.test')).toBeTruthy();
    expect(within(panel).getByText(/Ver código/)).toBeTruthy();
  });

  it('refuses limits above the platform ceilings and does not save', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites y dirección' }));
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
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites y dirección' }));
    fireEvent.change(screen.getByLabelText('Tu dirección de correo (opcional)'), { target: { value: 'sin-arroba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No es una dirección de correo válida.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('saves valid limits as a full replacement, in bytes, clearing an emptied address', async () => {
    mailboxes = [FACTURAS];
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites y dirección' }));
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

  it('shows the server problem next to the field it names', async () => {
    mailboxes = [FACTURAS];
    writeReply = {
      status: 422,
      body: { code: 'VALIDATION_ERROR', errors: [{ pointer: '/ownAddress', detail: 'No puede ser una dirección de la casilla global de la plataforma.' }] },
    };
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites y dirección' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No puede ser una dirección de la casilla global de la plataforma.')).toBeTruthy();
  });

  it('deletes a mailbox only after confirming', async () => {
    mailboxes = [FACTURAS, REMITOS];
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'Límites y dirección' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar casilla' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Los documentos que ya entraron a Arconte se conservan/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Casilla eliminada.')).toBeTruthy();
    expect(calls.find((c) => c.method === 'DELETE')?.url).toBe('/api/setup/email-mailboxes/mb-1');
    await waitFor(() => expect(screen.queryByRole('button', { name: /Facturas de proveedores/ })).toBeNull());
    expect(screen.getByRole('button', { name: /Remitos/ })).toBeTruthy();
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
