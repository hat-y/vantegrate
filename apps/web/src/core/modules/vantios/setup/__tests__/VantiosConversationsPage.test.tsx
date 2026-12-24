// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosConversationsPage } from '../VantiosConversationsPage';
import { CONV_ID, LIST, OTHER_ID, stubConversationsApi, type ConvApi } from './conversationFixtures';
import { json } from './fixtures';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

let api: ConvApi;

beforeEach(() => {
  window.history.replaceState({}, '', '/setup/administracion/vantios-conversaciones');
  api = stubConversationsApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosConversationsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const lists = () => api.urls.filter((u) => u.startsWith('/api/setup/vantios/conversations?'));
const lastList = () => new URL(lists().at(-1)!, 'http://x').searchParams;
const table = () => screen.getByRole('table', { name: /Conversaciones de VantiOS/ });
const result = (value: string) => fireEvent.change(screen.getByLabelText('Resultado'), { target: { value } });
const rowOf = (name: RegExp) => within(table()).getByText(name).closest('tr') as HTMLElement;

describe('Setup > VantiOS > Conversaciones: the table (artboard 05, state 1)', () => {
  it('lists every conversation with who, when, turns, tools, cost, latency and its state', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    const first = rowOf(/Facturas de noviembre/);
    const cells = within(first).getAllByRole('cell');
    expect(cells[0].textContent).toContain('Facturas de noviembre');
    expect(cells[1].textContent).toBe('Marcela Ibáñez');
    expect(within(cells[1]).getByRole('link', { name: 'Marcela Ibáñez' }).getAttribute('href')).toBe(
      '/setup/administracion/users?usuario=u1',
    );
    expect(cells[2].textContent).toBe('10 dicjue 16:42');
    expect(within(first).getByText('Arconte')).toBeTruthy();
    expect(cells.slice(3, 7).map((c) => c.textContent)).toEqual(['5', '6', 'US$\u00A00,0021', '7,6\u00A0s']);
    expect(within(first).getByText('Con error')).toBeTruthy();
    expect(within(first).getByText('Marcada como mala')).toBeTruthy();
    const second = rowOf(/Ventas de la semana/);
    expect(within(second).getByText('Bien')).toBeTruthy();
    expect(within(second).getByText('Sellium')).toBeTruthy();
  });

  it('sums up what the filters match with the server totals, not the rows of the page', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    const stat = (label: string) =>
      screen.getAllByText(label).find((el) => el.tagName === 'DIV')!.parentElement as HTMLElement;
    expect(within(stat('Conversaciones')).getByText('2')).toBeTruthy();
    expect(stat('Con error').textContent).toContain('1');
    expect(stat('Con error').textContent).toContain('50');
    expect(within(stat('Marcadas como malas')).getByText('1')).toBeTruthy();
    expect(within(stat('Costo')).getByText('US$ 0,0151')).toBeTruthy();
    expect(within(stat('Demora promedio')).getByText('5,5 s')).toBeTruthy();
  });

  it('asks the server for the last 30 days, newest first, 25 per page', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    const q = lastList();
    expect(q.get('orden')).toBe('fecha');
    expect(q.get('dir')).toBe('desc');
    expect(q.get('pagina')).toBe('1');
    expect(q.get('por_pagina')).toBe('25');
    expect(q.get('desde')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(q.get('hasta')).toBeNull();
    expect(q.get('con_error')).toBeNull();
  });

  it('sends each filter to the server: person, range, app, only errors, only 👎 and the text', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Diego Salvatierra' })).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Persona'), { target: { value: 'u2' } });
    await waitFor(() => expect(lastList().get('persona')).toBe('u2'));

    fireEvent.change(screen.getByLabelText('Rango de fechas'), { target: { value: '1' } });
    await waitFor(() => {
      const desde = lastList().get('desde')!;
      expect(desde).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date()));
    });

    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'sellium' } });
    await waitFor(() => expect(lastList().get('app')).toBe('sellium'));

    result('error');
    await waitFor(() => expect(lastList().get('con_error')).toBe('true'));
    expect(lastList().get('marcadas_negativo')).toBeNull();
    result('mala');
    await waitFor(() => expect(lastList().get('marcadas_negativo')).toBe('true'));
    expect(lastList().get('con_error')).toBeNull();
    result('ambas');
    await waitFor(() => expect(lastList().get('con_error')).toBe('true'));
    expect(lastList().get('marcadas_negativo')).toBe('true');

    fireEvent.change(screen.getByLabelText('Buscar en el texto'), { target: { value: ' arconte.insights ' } });
    await waitFor(() => expect(lastList().get('q')).toBe('arconte.insights'));
  });

  it('sorts by a column: ascending, then descending, then the default order again', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    const header = (name: string) => within(table()).getByRole('columnheader', { name: new RegExp(name) });
    const click = (name: string) => fireEvent.click(within(header(name)).getByRole('button'));
    const order = () => [lastList().get('orden'), lastList().get('dir')];
    expect(header('Cuándo').getAttribute('aria-sort')).toBe('descending');
    click('Costo');
    await waitFor(() => expect(order()).toEqual(['costo', 'asc']));
    expect(header('Costo').getAttribute('aria-sort')).toBe('ascending');
    expect(header('Cuándo').getAttribute('aria-sort')).toBe('none');
    click('Costo');
    await waitFor(() => expect(order()).toEqual(['costo', 'desc']));
    expect(header('Costo').getAttribute('aria-sort')).toBe('descending');
    click('Costo');
    await waitFor(() => expect(order()).toEqual(['fecha', 'desc']));
    expect(header('Costo').getAttribute('aria-sort')).toBe('none');
    click('Persona');
    await waitFor(() => expect(order()).toEqual(['persona', 'asc']));
    // The default order is the date descending, so its header goes on to ascending.
    click('Cuándo');
    await waitFor(() => expect(order()).toEqual(['fecha', 'asc']));
    click('Cuándo');
    await waitFor(() => expect(order()).toEqual(['fecha', 'desc']));
    click('Cuándo');
    await waitFor(() => expect(order()).toEqual(['fecha', 'asc']));
  });

  it('pages through the matches', async () => {
    api.list = () =>
      json({ ...LIST, totals: { ...LIST.totals, conversations: 60 }, items: LIST.items });
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    expect(screen.getByText('Mostrando 1–2 de 60 conversaciones')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Anterior' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(lastList().get('pagina')).toBe('2'));
    await waitFor(() => expect(screen.getByText('Mostrando 26–27 de 60 conversaciones')).toBeTruthy());
    // A filter goes back to the first page.
    result('error');
    await waitFor(() => expect(lastList().get('pagina')).toBe('1'));
  });

  it('says there is nothing for these filters and clears them', async () => {
    api.list = () => json({ items: [], totals: { conversations: 0, withErrors: 0, markedDown: 0, costMicroUsd: 0 }, page: 1, pageSize: 25 });
    renderPage();
    await screen.findByText('No hay conversaciones con estos filtros');
    expect(screen.queryByRole('button', { name: 'Limpiar filtros', hidden: false })).toBeTruthy();
    result('error');
    await waitFor(() => expect(lastList().get('con_error')).toBe('true'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Limpiar filtros' })[0]);
    await waitFor(() => expect(lastList().get('con_error')).toBeNull());
  });

  it('explains a 403 with the permission to ask for, and shows other failures with a retry', async () => {
    api.list = () => json({ detail: 'missing capability tool.vantios-conversations:execute' }, 403);
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('permiso «Conversaciones» de VantiOS');
    cleanup();

    api = stubConversationsApi();
    let fail = true;
    api.list = () => (fail ? json({ detail: 'Se cayó' }, 500) : json(LIST));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('Ocurrió un error en el servidor. Intentá de nuevo.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText('Ventas de la semana por vendedor');
  });
});

describe('opening a conversation (state 2) and coming back', () => {
  it('opens the row in the address bar, shows it, and Volver / Esc / the browser Back return to the table with the filters kept', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    fireEvent.click(within(table()).getByRole('button', { name: 'Facturas de noviembre y pedido de Almacén Don Raúl' }));
    await screen.findByRole('heading', { level: 1, name: 'Facturas de noviembre y pedido de Almacén Don Raúl' });
    expect(window.location.search).toBe(`?c=${CONV_ID}`);
    expect(api.urls).toContain(`/api/setup/vantios/conversations/${CONV_ID}`);
    expect(screen.queryByRole('heading', { level: 1, name: 'Conversaciones' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Volver a la lista/ }));
    await screen.findByRole('heading', { level: 1, name: 'Conversaciones' });
    expect(window.location.search).toBe('');

    // Esc does the same.
    fireEvent.click(within(table()).getByRole('button', { name: /Ventas de la semana/ }));
    await waitFor(() => expect(window.location.search).toBe(`?c=${OTHER_ID}`));
    await screen.findByText(/Esta conversación ya no existe/);
    fireEvent.keyDown(document, { key: 'Escape' });
    await screen.findByRole('heading', { level: 1, name: 'Conversaciones' });
    expect(window.location.search).toBe('');

    // And so does the browser's Back button.
    fireEvent.click(within(table()).getByRole('button', { name: /Facturas de noviembre/ }));
    await screen.findByRole('heading', { level: 1, name: /Facturas de noviembre/ });
    window.history.back();
    await screen.findByRole('heading', { level: 1, name: 'Conversaciones' });
  });

  it('keeps the filters while a conversation is open', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    result('error');
    await waitFor(() => expect(lastList().get('con_error')).toBe('true'));
    fireEvent.click(within(table()).getByRole('button', { name: /Facturas de noviembre/ }));
    await screen.findByRole('heading', { level: 1, name: /Facturas de noviembre/ });
    fireEvent.keyDown(document, { key: 'Escape' });
    await screen.findByRole('heading', { level: 1, name: 'Conversaciones' });
    expect((screen.getByLabelText('Resultado') as HTMLSelectElement).value).toBe('error');
  });

  it('opens a conversation straight from a link with ?c= and goes back to the table without leaving the page', async () => {
    window.history.replaceState({}, '', `/setup/administracion/vantios-conversaciones?c=${CONV_ID}`);
    renderPage();
    await screen.findByRole('heading', { level: 1, name: /Facturas de noviembre/ });
    fireEvent.click(screen.getByRole('button', { name: /Volver a la lista/ }));
    await screen.findByRole('heading', { level: 1, name: 'Conversaciones' });
    expect(window.location.search).toBe('');
  });
});

describe('the filters live in the URL', () => {
  const params = () => Object.fromEntries(new URLSearchParams(window.location.search));

  it('a shared link restores them and unknown values fall back', async () => {
    window.history.replaceState({}, '', '?q=facturas&dias=7&app=sellium&resultado=error&orden=costo&pagina=nada&persona=nadie');
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('facturas');
    await waitFor(() => expect(lastList().get('persona')).toBeNull());
    expect(lastList().get('q')).toBe('facturas');
    expect(lastList().get('app')).toBe('sellium');
    expect(lastList().get('con_error')).toBe('true');
    expect([lastList().get('orden'), lastList().get('dir'), lastList().get('pagina')]).toEqual(['costo', 'desc', '1']);
  });

  it('writes what differs from the default, without history entries, and keeps it around a conversation', async () => {
    renderPage();
    await screen.findByText('Ventas de la semana por vendedor');
    const entries = window.history.length;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fac' } });
    fireEvent.change(screen.getByLabelText('Rango de fechas'), { target: { value: '7' } });
    expect(params()).toEqual({ q: 'fac', dias: '7' });
    expect(window.history.length).toBe(entries);
    fireEvent.click(within(table()).getByRole('button', { name: /Facturas de noviembre/ }));
    expect(params()).toEqual({ q: 'fac', dias: '7', c: CONV_ID });
  });
});
