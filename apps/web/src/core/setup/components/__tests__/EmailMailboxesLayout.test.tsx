// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/setup/administracion/correo',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => nav.params,
}));

import { EmailMailboxesPage } from '../EmailMailboxesPage';

const MIB = 1024 * 1024;
const box = (key: string, extra: Partial<EmailMailboxDto> = {}): EmailMailboxDto => ({
  id: `id-${key}`,
  key,
  name: `Casilla ${key}`,
  purpose: 'arconte',
  ownAddress: `${key}@empresa.test`,
  aliasAddress: `entrada+acme.${key}@mail.vantegrate.test`,
  maxAttachments: 5,
  maxAttachmentBytes: 2 * MIB,
  platformMaxAttachments: 10,
  platformMaxAttachmentBytes: 4 * MIB,
  ...extra,
});
const mail = (id: string, extra: Partial<EmailMessageDto> = {}): EmailMessageDto => ({
  id,
  receivedAt: new Date().toISOString(),
  messageId: `<${id}@x>`,
  from: 'proveedor@sur.test',
  subject: `Factura ${id}`,
  result: 'created',
  documentsCreated: 1,
  discarded: [],
  ...extra,
});
const FAILING = {
  imap: { enabled: true, host: 'imap.gmail.com', port: 993, folder: 'INBOX', credential: 'gmail', lastError: 'No se pudo iniciar sesión.' },
};
const CONFIRMATION = { result: 'ignored', reason: 'FORWARDING_CONFIRMATION', documentsCreated: 0, confirmationCode: '123456' };

let mailboxes: EmailMailboxDto[];
let messages: Record<string, EmailMessageDto[]>;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  nav.params = new URLSearchParams();
  mailboxes = [];
  messages = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/arconte/settings') return json({ features: { EmailIntake: true } });
      const match = /\/([^/]+)\/messages$/.exec(url);
      if (match) return json({ messages: messages[match[1]] ?? [] });
      return json({ mailboxes, platformMaxAttachments: 10, platformMaxAttachmentBytes: 4 * MIB });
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

const renderPage = () =>
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <EmailMailboxesPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );

describe('Correo: list layout', () => {
  it('shows up to three mailboxes as cards, without a mailbox table', async () => {
    mailboxes = [box('a'), box('b'), box('c')];
    messages = { 'id-a': [mail('1', { documentsCreated: 3 })] };
    renderPage();
    const cards = await screen.findByRole('region', { name: 'Casillas' });
    expect(within(cards).getAllByRole('button', { name: /^Abrir casilla/ })).toHaveLength(3);
    expect(screen.queryByRole('table', { name: 'Casillas de correo' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Buscar casillas' })).toBeNull();
    expect(within(cards).getAllByText('documentos este mes')).toHaveLength(3);
    expect(await within(cards).findByText('3')).toBeTruthy();
  });

  it('switches to a table from four mailboxes, problems first, with search, state filter, count and menu', async () => {
    mailboxes = [box('a'), box('b'), box('falla', FAILING), box('confirma')];
    messages = { 'id-a': [mail('1')], 'id-confirma': [mail('2', CONFIRMATION)] };
    renderPage();
    const table = await screen.findByRole('table', { name: 'Casillas de correo' });
    const names = () =>
      within(table)
        .getAllByRole('button', { name: /^Abrir casilla/ })
        .map((b) => b.textContent);
    expect(names()).toEqual(['Casilla falla', 'Casilla confirma', 'Casilla a', 'Casilla b']);
    expect(within(table).getByText('No conecta')).toBeTruthy();
    expect(within(table).getByText('Falta confirmar')).toBeTruthy();
    expect(screen.getByText('4 de 4 casillas')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'failing' } });
    expect(names()).toEqual(['Casilla falla']);
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: '' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar casillas' }), { target: { value: 'acme.b@' } });
    expect(names()).toEqual(['Casilla b']);
    expect(screen.getByText('1 de 4 casillas')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Casilla b»' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Abrir',
      'Copiar la dirección',
      'Eliminar casilla',
    ]);
  });

  it('lists the latest mails of every mailbox and filters them by mailbox, result and text', async () => {
    mailboxes = [box('a'), box('b')];
    messages = {
      'id-a': [mail('1')],
      'id-b': [mail('2', { result: 'ignored', reason: 'NO_VALID_ATTACHMENTS', documentsCreated: 0 })],
    };
    renderPage();
    const table = await screen.findByRole('table', { name: 'Últimos correos recibidos' });
    expect(within(table).getByText('En Arconte')).toBeTruthy();
    expect(within(table).getByText('Sin adjuntos')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Casilla'), { target: { value: 'id-b' } });
    expect(screen.getByText('1 de 2 correos')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Casilla'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Resultado'), { target: { value: 'arconte' } });
    expect(screen.queryByText('Factura 2')).toBeNull();
    fireEvent.change(screen.getByLabelText('Resultado'), { target: { value: '' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar correos' }), { target: { value: 'factura 2' } });
    expect(screen.queryByText('Factura 1')).toBeNull();
  });
});

describe('Correo: the address to forward to', () => {
  const ALIAS = 'entrada+acme.a@mail.vantegrate.test';

  it('is always the one Vantegrate gives, never the company mailbox, in the list and the detail', async () => {
    mailboxes = [box('a')];
    renderPage();
    const cards = await screen.findByRole('region', { name: 'Casillas' });
    expect(within(cards).getByText(ALIAS)).toBeTruthy();
    expect(within(cards).queryByText('a@empresa.test')).toBeNull();

    cleanup();
    nav.params = new URLSearchParams('casilla=a');
    renderPage();
    const panel = await screen.findByRole('region', { name: ALIAS });
    expect(within(panel).getByText('Reenviá tus correos a esta dirección')).toBeTruthy();
    expect(within(panel).queryByText('a@empresa.test')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Copiar la dirección de Casilla a' }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ALIAS));
    const own = await screen.findByRole('button', { name: /La casilla de tu empresa/ });
    expect(own.textContent).toContain('a@empresa.test');

    fireEvent.click(screen.getByRole('button', { name: /Cómo reenviar/ }));
    const steps = screen.getByRole('dialog');
    expect(within(steps).getByText(ALIAS)).toBeTruthy();
    expect(within(steps).queryByText('a@empresa.test')).toBeNull();
  });
});

describe('Correo: windows with unsaved changes', () => {
  it('asks before throwing the changes away and keeps them when the person stays', async () => {
    mailboxes = [box('a')];
    nav.params = new URLSearchParams('casilla=a');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Archivos por correo/ }));
    fireEvent.change(screen.getByLabelText('Adjuntos por correo'), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Seguir editando' }));
    expect((screen.getByLabelText('Adjuntos por correo') as HTMLInputElement).value).toBe('8');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
