// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { VantiosSummaryPage } from '../VantiosSummaryPage';
import { MODELS, MODELS_SETTINGS, SETTINGS, USAGE, json } from './fixtures';

const person = (id: string, displayName: string, isActive = true) => ({ id, displayName, isActive, email: `${id}@bravik.test` });
const USERS = [
  person('u1', 'Julián Benítez'),
  person('u2', 'Camila Ferreyra'),
  person('u3', 'Martín Acosta'),
  person('u4', 'Sofía Luna'),
  person('u5', 'Baja Anterior', false),
];

let replies: Record<string, () => Response>;
let urls: string[];

beforeEach(() => {
  urls = [];
  replies = {
    settings: () => json(SETTINGS),
    usage: () => json(USAGE),
    users: () => json({ users: USERS }),
    conversations: () =>
      json({ items: [], totals: { conversations: 212, withErrors: 4, markedDown: 3, costMicroUsd: 1 }, page: 1, pageSize: 1 }),
    'models-settings': () => json(MODELS_SETTINGS),
    models: () => json(MODELS),
    profile: () => json({ published: { version: 7 }, nucleoVersion: '2', tenantName: 'Bravik' }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const name = url.split('?')[0].split('/').at(-1) as string;
      return replies[name] ? replies[name]() : json({}, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <QueryTestWrapper>
      <VantiosSummaryPage />
    </QueryTestWrapper>,
  );
}

const panel = () => screen.getByRole('region', { name: 'VantiOS' });
const stat = (label: string) => within(panel()).getByText(label).parentElement as HTMLElement;
const settingsRow = (name: RegExp) => within(screen.getByRole('list', { name: 'Ajustes de VantiOS' })).getByRole('link', { name });

describe('Setup > VantiOS > Resumen', () => {
  it('says whether VantiOS is on and used: people, conversations of the month and who uses it most', async () => {
    renderPage();
    await within(await screen.findByRole('region', { name: 'VantiOS' })).findByText('3 de 4');
    expect(within(panel()).getByText('Encendido')).toBeTruthy();
    expect(within(panel()).getByText('Uso · diciembre')).toBeTruthy();
    expect(within(stat('Personas que lo usan')).getByText('Falta Sofía Luna')).toBeTruthy();
    await waitFor(() => expect(within(stat('Conversaciones este mes')).getByText('212')).toBeTruthy());
    expect(within(stat('Marcadas como malas')).getByText('3')).toBeTruthy();
    expect(within(stat('Marcadas como malas')).getByText('1 de cada 100')).toBeTruthy();
    expect(within(stat('Con error')).getByText('4')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Parte del uso por persona' });
    expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual([
      'Julián Benítez52 %',
      'Camila Ferreyra30 %',
      'Martín Acosta17 %',
    ]);
    expect(within(list).getByRole('link', { name: 'Julián Benítez' }).getAttribute('href')).toBe(
      '/setup/administracion/users?usuario=u1',
    );
    expect(panel().querySelector('svg.vantios-logo')).toBeTruthy();
    expect(document.querySelector('.vantios-mark')).toBeNull();
    const query = new URL(urls.find((u) => u.includes('/conversations?'))!, 'http://x').searchParams;
    expect(query.get('desde')).toMatch(/^\d{4}-\d{2}-01$/);
    expect(query.get('por_pagina')).toBe('1');
  });

  it('shows no cost figure, and leads to each setting with its current value', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Ajustes de VantiOS' });
    await waitFor(() => expect(settingsRow(/Modelo de IA/).textContent).toContain('OpenAI: GPT-6 Luna'));
    await waitFor(() => expect(settingsRow(/Instrucciones/).textContent).toContain('Versión 7'));
    expect(settingsRow(/General/).getAttribute('href')).toBe('/setup/administracion/vantios');
    expect(settingsRow(/General/).textContent).toContain('Encendido');
    expect(settingsRow(/Consumo y topes/).textContent).toContain('US$ 150,00 por mes');
    expect(settingsRow(/Conversaciones/).getAttribute('href')).toBe('/setup/administracion/vantios-conversaciones');
    expect(document.body.textContent).not.toContain('41,20');
  });

  it('draws the conversations of each day of the month and asks for them once', async () => {
    replies.conversations = () =>
      json({
        items: [],
        totals: { conversations: 212, withErrors: 1, markedDown: 0, costMicroUsd: 1 },
        page: 1,
        pageSize: 1,
        month: {
          monthStart: '2026-12-01',
          today: '2026-12-22',
          daysInMonth: 31,
          conversations: 230,
          byDay: [
            { day: '2026-12-01', conversations: 9 },
            { day: '2026-12-22', conversations: 14 },
          ],
        },
      });
    renderPage();
    const chart = await screen.findByRole('img', { name: /Conversaciones por día de diciembre: 230 en el mes/ });
    expect(panel().contains(chart)).toBe(true);
    const table = within(panel()).getByRole('table', { name: 'Conversaciones por día' });
    expect(within(table).getAllByRole('row')).toHaveLength(23);
    expect(within(stat('Marcadas como malas')).getByText('0 de cada 100')).toBeTruthy();
    expect(within(stat('Con error')).getByText('Menos de 1 de cada 100')).toBeTruthy();
    expect(urls.filter((u) => u.includes('/conversations'))).toHaveLength(1);
    expect(urls.find((u) => u.includes('/conversations'))).toContain('por_dia=true');
  });

  it('shows no figure of a month without conversations, only that there is no data yet', async () => {
    replies.conversations = () =>
      json({ items: [], totals: { conversations: 0, withErrors: 0, markedDown: 0, costMicroUsd: 0 }, page: 1, pageSize: 1 });
    renderPage();
    await screen.findByText('Todavía no hay conversaciones este mes.');
    expect(screen.queryByText('Conversaciones este mes')).toBeNull();
    expect(screen.queryByText('Marcadas como malas')).toBeNull();
    expect(screen.queryByText('Con error')).toBeNull();
    expect(screen.queryByRole('img', { name: /Conversaciones por día/ })).toBeNull();
  });

  it('leaves out what the account may not read (403)', async () => {
    const no = () => json({ code: 'FORBIDDEN' }, 403);
    replies.conversations = no;
    replies['models-settings'] = no;
    renderPage();
    await screen.findByText('3 de 4');
    await waitFor(() => expect(screen.queryByText('Conversaciones este mes')).toBeNull());
    expect(screen.queryByText('Con error')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('link', { name: /Modelo de IA/ })).toBeNull());
    expect(screen.queryByRole('link', { name: /Conversaciones/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('offers a retry for a figure that failed and never shows it as zero', async () => {
    replies.usage = () => json({ message: 'boom' }, 500);
    renderPage();
    await screen.findByText('No pudimos cargar quién lo usa.');
    expect(within(stat('Personas que lo usan')).getByText('—')).toBeTruthy();
    expect(within(panel()).queryByText('0')).toBeNull();
    replies.usage = () => json(USAGE);
    fireEvent.click(within(stat('Personas que lo usan')).getByRole('button', { name: 'Reintentar' }));
    await screen.findByText('3 de 4');
  });

  it('counts the people who used it when the list of people cannot be read', async () => {
    replies.users = () => json({ code: 'FORBIDDEN' }, 403);
    renderPage();
    await screen.findByRole('list', { name: 'Parte del uso por persona' });
    await waitFor(() => expect(within(stat('Personas que lo usan')).getByText('3')).toBeTruthy());
    expect(screen.queryByText(/Falta/)).toBeNull();
  });
});
