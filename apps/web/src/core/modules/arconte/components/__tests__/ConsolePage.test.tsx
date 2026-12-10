// @vitest-environment jsdom
// Consola de Arconte seen from the outside: the views and their counts, the chips on the rows, the
// requests each filter sends, the Arconte cards in a thread and where "Abrir en Arconte" goes.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import ConsolePage from '../ConsolePage';
import { installFetch, json, makeDoc, renderWithProviders } from './kit';

function conversation(id: string, name: string, code: string, status: string, supplier: string | null) {
  return {
    conversation: {
      id,
      sessionKey: `54911${id}`,
      phoneNumber: `54911${id}`,
      displayName: name,
      channel: 'Whatsapp',
      isHumanInTheLoop: false,
      needsHumanIntervention: false,
      hadHumanIntervention: false,
      isClosed: false,
      lastMessageDate: '2026-06-15T10:41:00Z',
      lastMessagePreview: 'Factura adjunta',
      isUnread: false,
      createdAt: '2026-06-15T10:00:00Z',
    },
    latestDocument: { code, status, supplierName: supplier ?? undefined },
    documentCount: 1,
  };
}

const COUNTS = { all: 3, review: 1, error: 1, approved: 1, mine: 2, exported: 0 };
const ROWS = [
  conversation('c1', 'Marcela Giménez', 'ARC-000147', 'review', 'Distribuidora Pampa Norte S.R.L.'),
  conversation('c2', 'scanner@imprenta-sur.example', 'ARC-000149', 'error', null),
  conversation('c3', 'María Laura Quiroga', 'ARC-000133', 'approved', 'Imprenta Sur'),
];

function api() {
  return installFetch(
    (c) =>
      c.url.pathname === '/api/arconte/conversations' ? json({ conversations: ROWS, counts: COUNTS }) : undefined,
    (c) =>
      c.url.pathname === '/api/arconte/conversations/c1/messages'
        ? json({
            messages: [
              { id: 'm1', conversationId: 'c1', text: '[document]', isInbound: true, isAgentMessage: false, isHumanMessage: false, displayName: 'Marcela Giménez', sentDate: '2026-06-15T10:41:00Z', source: 'channel' },
              { id: 'm2', conversationId: 'c1', text: 'Recibimos tu factura A 0004-00012345 de Distribuidora Pampa Norte S.R.L. La estamos revisando.', isInbound: false, isAgentMessage: true, isHumanMessage: false, displayName: 'Arconte', sentDate: '2026-06-15T10:42:00Z', source: 'arconte' },
            ],
          })
        : undefined,
    (c) =>
      c.url.pathname === '/api/arconte/conversations/c1/documents'
        ? json({
            documents: [
              makeDoc({ id: 'doc-9', code: 'ARC-000147', status: 'review', sourceReference: 'c1:m1', totalAmount: '1210.00', supplierName: 'Distribuidora Pampa Norte S.R.L.' }),
            ],
          })
        : undefined,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Consola de Arconte', () => {
  it('shows the six views with their counts and the document chip of every row', async () => {
    api();
    renderWithProviders(<ConsolePage />);
    await screen.findByText('ARC-000147 · En revisión');
    const views = screen.getByRole('navigation', { name: 'Vistas de Arconte' });
    expect(within(views).getByRole('button', { name: /Todas con documentos\s*3/ })).toBeTruthy();
    expect(within(views).getByRole('button', { name: /Para revisar\s*1/ })).toBeTruthy();
    expect(within(views).getByRole('button', { name: /Con error\s*1/ })).toBeTruthy();
    expect(within(views).getByRole('button', { name: /Listas para exportar\s*1/ })).toBeTruthy();
    expect(within(views).getByRole('button', { name: /Mías\s*2/ })).toBeTruthy();
    expect(within(views).getByRole('button', { name: /Exportadas\s*0/ })).toBeTruthy();
    expect(screen.getByText('ARC-000149 · Con error')).toBeTruthy();
    expect(screen.getByText('ARC-000133 · Aprobado')).toBeTruthy();
    expect(screen.getByText(/Queda en las dos\./)).toBeTruthy();
    // Correo is a future channel: not offered.
    fireEvent.click(screen.getByRole('button', { name: /Filtros/ }));
    expect(screen.queryByRole('option', { name: /Correo/ })).toBeNull();
  });

  it('asks the API for the view, the channel, the document status and the supplier', async () => {
    const fetched = api();
    renderWithProviders(<ConsolePage />);
    await screen.findByText('ARC-000147 · En revisión');
    expect(fetched.last('GET', '/api/arconte/conversations')?.url.search).toBe('');

    fireEvent.click(screen.getByRole('button', { name: /Para revisar/ }));
    await waitFor(() => expect(fetched.last('GET', '/api/arconte/conversations')?.url.searchParams.get('view')).toBe('review'));

    fireEvent.click(screen.getByRole('button', { name: /Filtros/ }));
    fireEvent.change(screen.getByLabelText('Canal'), { target: { value: 'Whatsapp' } });
    fireEvent.change(screen.getByLabelText('Estado del documento'), { target: { value: 'error' } });
    fireEvent.change(screen.getByLabelText('Proveedor'), { target: { value: 'Pampa' } });
    await waitFor(() => {
      const q = fetched.last('GET', '/api/arconte/conversations')!.url.searchParams;
      expect([q.get('view'), q.get('canal'), q.get('estado'), q.get('proveedor')]).toEqual(['review', 'Whatsapp', 'error', 'Pampa']);
    });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ARC-000147' } });
    await waitFor(() => expect(fetched.last('GET', '/api/arconte/conversations')!.url.searchParams.get('search')).toBe('ARC-000147'));
  });

  it('opens a thread with the Arconte card after the message and a link to the document', async () => {
    api();
    renderWithProviders(<ConsolePage />);
    fireEvent.click(await screen.findByTestId('console-row-c1'));
    const card = await screen.findByRole('article', { name: 'Documento enviado a Arconte ARC-000147' });
    expect(within(card).getByText('Enviado a Arconte')).toBeTruthy();
    expect(within(card).getByText('En revisión')).toBeTruthy();
    expect(within(card).getByText('Distribuidora Pampa Norte S.R.L.')).toBeTruthy();
    expect(within(card).getByText(/1\.210,00/)).toBeTruthy();
    expect(within(card).getByRole('link', { name: /Abrir en Arconte/ }).getAttribute('href')).toBe('/arconte/documentos/doc-9');
    // The message that carried the file comes first, the card right after it, then Arconte's reply.
    const order = screen.getAllByTestId('console-message').map((m) => m.getAttribute('data-source'));
    expect(order).toEqual(['channel', 'arconte']);
    const thread = screen.getByLabelText('Mensajes');
    const parts = Array.from(thread.children).map((n) => n.tagName + (n.getAttribute('data-source') ?? ''));
    expect(parts).toEqual(['DIVchannel', 'ARTICLE', 'DIVarconte']);
    expect(screen.getByText('Respuesta automática')).toBeTruthy();
  });
});
