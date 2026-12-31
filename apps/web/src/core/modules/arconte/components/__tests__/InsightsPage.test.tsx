// @vitest-environment jsdom
// Estadísticas, seen from the outside: the figures of the API in the cards and charts (es-AR),
// the period selector and Actualizar (the requests that leave the browser), and the empty and
// error states.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InsightsPage from '../InsightsPage';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import type { ArconteInsights } from '../../lib/contract';
import { installFetch, json, problem, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

function insights(over: Partial<ArconteInsights> = {}): ArconteInsights {
  return {
    days: 30,
    granularity: 'day',
    received: 214,
    read: 199,
    untouched: 151,
    waiting: 17,
    failed: 9,
    withAlerts: 28,
    averageSeconds: '11.4',
    manualMinutes: 5,
    hoursSaved: '12.6',
    amountProcessed: '48732915.40',
    amountCurrency: 'ARS',
    totals: [
      { key: 'ARS', total: 159, amount: '48732915.40', currency: undefined },
      { key: 'USD', total: 2, amount: '900.00', currency: undefined },
    ],
    series: [
      { key: '2026-06-01', total: 9, amount: undefined, currency: undefined },
      { key: '2026-06-02', total: 0, amount: undefined, currency: undefined },
      { key: '2026-06-03', total: 12, amount: undefined, currency: undefined },
    ],
    topSuppliers: [
      { key: 'Distribuidora Pampeana S.A.', total: 38, amount: '14280450.00', currency: 'ARS' },
      { key: 'Logística Andina S.R.L.', total: 27, amount: '9865120.50', currency: 'ARS' },
    ],
    byStatus: [
      { key: 'processing', total: 6 },
      { key: 'review', total: 17 },
      { key: 'validated', total: 23 },
      { key: 'approved', total: 118 },
      { key: 'exported', total: 41 },
      { key: 'error', total: 9 },
    ].map((s) => ({ ...s, amount: undefined, currency: undefined })),
    bySource: [
      { key: 'upload', total: 96 },
      { key: 'whatsapp', total: 71 },
      { key: 'email', total: 47 },
    ].map((s) => ({ ...s, amount: undefined, currency: undefined })),
    ...over,
  };
}

function api(byDays: Record<number, ArconteInsights | Response>) {
  return installFetch((c) => {
    if (c.url.pathname !== '/api/arconte/insights') return undefined;
    const out = byDays[Number(c.url.searchParams.get('days'))];
    return out instanceof Response ? out : out ? json(out) : undefined;
  });
}

const kpi = (id: string) => screen.getByTestId(`kpi-${id}`).textContent;

beforeEach(() => {
  resetNav();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Estadísticas', () => {
  it('«/» opens «Buscar pantalla» ready to type', async () => {
    api({ 30: insights() });
    renderWithProviders(
      <>
        <GlobalSearch />
        <InsightsPage />
      </>,
    );
    await screen.findByTestId('kpi-received');
    fireEvent.keyDown(document.body, { key: '/' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar pantalla' })),
    );
  });

  it('shows the real figures of the period in Argentine format', async () => {
    const fetch = api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');

    expect(fetch.last('GET', '/api/arconte/insights')?.url.searchParams.get('days')).toBe('30');
    expect(kpi('received')).toBe('214');
    expect(kpi('untouched')).toBe('76%'); // 151 of 199 read
    expect(screen.getByText('151 de 199 documentos leídos')).toBeTruthy();
    expect(kpi('waiting')).toBe('17');
    expect(kpi('failed')).toBe('9');
    expect(kpi('alerts')).toBe('28');
    expect(kpi('average')).toBe('11,4 s');
    expect(kpi('hours')).toBe('12,6 h');
    expect(screen.getByText('Estimado: 5 min por documento que nadie tocó')).toBeTruthy();
    expect(kpi('amount')).toBe('$ 48.732.915');
    expect(screen.getByText('En 159 documentos aprobados o exportados (más otras monedas)')).toBeTruthy();
  });

  it('draws the suppliers, the status bars and the channels from the API', async () => {
    api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');

    const suppliers = within(screen.getByRole('list', { name: 'Proveedores con mayor monto' }));
    expect(suppliers.getByText('Distribuidora Pampeana S.A.')).toBeTruthy();
    expect(suppliers.getByText('14.280.450,00')).toBeTruthy();
    expect(suppliers.getByText('38 doc.')).toBeTruthy();

    const states = within(screen.getByRole('list', { name: 'Documentos por estado' })).getAllByRole('listitem');
    expect(states.map((li) => li.textContent)).toEqual([
      'Procesando2,8%6',
      'Revisión7,9%17',
      'Validado10,7%23',
      'Aprobado55,1%118',
      'Exportado19,2%41',
      'Error4,2%9',
    ]);

    const channels = within(screen.getByRole('list', { name: 'Documentos por canal de ingreso' }));
    expect(channels.getByText('Subida manual')).toBeTruthy();
    expect(channels.getByText('96 · 45%')).toBeTruthy();
    expect(channels.getByText('71 · 33%')).toBeTruthy();
  });

  it('draws each status as a straight bar of its colour against the total of the period, and no ring', async () => {
    const fetch = api({
      30: insights({
        byStatus: [
          { key: 'review', total: 1500 },
          { key: 'approved', total: 500 },
          { key: 'error', total: 0 },
        ].map((s) => ({ ...s, amount: undefined, currency: undefined })),
      }),
    });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');

    const list = screen.getByRole('list', { name: 'Documentos por estado' });
    const bars = [...list.querySelectorAll('i')];
    expect(bars.map((i) => i.style.width)).toEqual(['75%', '25%', '0px']);
    expect(bars.map((i) => i.className.split(' ').pop())).toEqual([
      'bg-status-warning',
      'bg-status-success',
      'bg-status-danger',
    ]);
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Revisión75,0%1.500',
      'Aprobado25,0%500',
      'Error0,0%0',
    ]);
    expect(screen.getByTestId('status-total').textContent).toBe('2.000documentos');
    expect(screen.queryByRole('img', { name: /Documentos por estado/ })).toBeNull();
    expect(list.closest('[aria-labelledby="arconte-h-status"]')!.querySelector('svg')).toBeNull();
    expect(fetch.count('GET', '/api/arconte/insights')).toBe(1);
  });

  it('says zero for every status of a period whose documents have none', async () => {
    api({ 30: insights({ byStatus: [{ key: 'review', total: 0, amount: undefined, currency: undefined }] }) });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    const list = screen.getByRole('list', { name: 'Documentos por estado' });
    expect(list.textContent).toBe('Revisión0,0%0');
    expect(list.querySelector('i')!.style.width).toBe('0px');
    expect(screen.getByTestId('status-total').textContent).toBe('0documentos');
  });

  it('keeps the type on the scale: nothing under 12 px and no weight over 700', async () => {
    api({ 30: insights() });
    const { container } = renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    const classes = [...container.querySelectorAll('[class]')].flatMap((el) => (el.getAttribute('class') ?? '').split(/\s+/));
    const offScale = classes.filter((c) => /(^|:)(text-\[\d+(\.\d+)?(px|rem)\]|font-(extrabold|black))$/.test(c));
    expect(offScale).toEqual([]);
  });

  it('shows the total of the period until a day is gone over, and returns to it', async () => {
    api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');

    const headline = () => screen.getByTestId('volume-selected').parentElement!.textContent;
    const total = '21documentos en el período';
    const chart = screen.getByRole('group', { name: /Gráfico de documentos recibidos por día: 21 en el período/ });
    const marker = () => chart.querySelector('circle');
    expect(headline()).toBe(total);
    expect(marker()).toBeNull();

    // From no selection, left and End start at the last day; right and Home at the first.
    for (const [key, shown] of [['ArrowLeft', '12'], ['End', '12'], ['ArrowRight', '9'], ['Home', '9']]) {
      fireEvent.keyDown(chart, { key });
      expect(screen.getByTestId('volume-selected').textContent).toBe(shown);
      expect(marker()).not.toBeNull();
      fireEvent.blur(chart);
      expect(headline()).toBe(total);
      expect(marker()).toBeNull();
    }

    fireEvent.keyDown(chart, { key: 'End' });
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(headline()).toBe('0documentos el 02/06/2026');
    expect(screen.getByText('0 documentos el 02/06/2026', { selector: '[role="status"]' })).toBeTruthy();

    chart.getBoundingClientRect = () => ({ left: 0, width: 700 }) as DOMRect;
    fireEvent(chart, new MouseEvent('pointermove', { bubbles: true, clientX: 0 }));
    expect(headline()).toBe('9documentos el 01/06/2026');
    fireEvent.pointerLeave(chart);
    expect(headline()).toBe(total);
    expect(marker()).toBeNull();
  });

  it('a tap shows its day until the person touches elsewhere or scrolls', async () => {
    api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    const headline = () => screen.getByTestId('volume-selected').parentElement!.textContent;
    const total = '21documentos en el período';
    const chart = screen.getByRole('group', { name: /Gráfico de documentos recibidos por día/ });
    chart.getBoundingClientRect = () => ({ left: 0, width: 700 }) as DOMRect;
    // jsdom has no PointerEvent with a type.
    const touch = (target: Element, type: string) =>
      fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, clientX: 0 }), { pointerType: 'touch' }));

    touch(chart, 'pointerdown');
    touch(chart, 'pointerup');
    touch(chart, 'pointerout'); // React hears "leave" through it.
    expect(headline()).toBe('9documentos el 01/06/2026');
    touch(document.body, 'pointerdown');
    expect(headline()).toBe(total);

    touch(chart, 'pointerdown');
    touch(chart, 'pointercancel'); // The browser took the gesture to scroll.
    touch(chart, 'pointerout');
    expect(headline()).toBe(total);
  });

  it('switches the period, asking the API for it, and labels weekly series', async () => {
    const fetch = api({
      30: insights(),
      365: insights({
        days: 365,
        granularity: 'week',
        received: 1000,
        series: [
          { key: '2026-06-01', total: 40, amount: undefined, currency: undefined },
          { key: '2026-06-08', total: 55, amount: undefined, currency: undefined },
        ],
      }),
    });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    expect(screen.getByRole('button', { name: '30 días' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '1 año' }));
    await waitFor(() => expect(kpi('received')).toBe('1.000'));
    expect(fetch.last('GET', '/api/arconte/insights')?.url.searchParams.get('days')).toBe('365');
    expect(screen.getByRole('button', { name: '1 año' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Por semana, en el período elegido')).toBeTruthy();
    expect(screen.getByTestId('volume-selected').textContent).toBe('95');
    fireEvent.keyDown(screen.getByRole('group', { name: /por semana/ }), { key: 'End' });
    expect(screen.getByText('la semana del', { exact: false, selector: 'span:not([role])' })).toBeTruthy();
  });

  it('Actualizar asks again for the same period', async () => {
    const fetch = api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    expect(fetch.count('GET', '/api/arconte/insights')).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(fetch.count('GET', '/api/arconte/insights')).toBe(2));
  });

  it('shows no amount nor suppliers when nothing was approved', async () => {
    api({
      30: insights({
        untouched: 0,
        averageSeconds: undefined,
        hoursSaved: '0.0',
        amountProcessed: '0',
        amountCurrency: undefined,
        totals: [],
        topSuppliers: [],
      }),
    });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    expect(kpi('amount')).toBe('—');
    expect(kpi('average')).toBe('—');
    expect(kpi('hours')).toBe('0,0 h');
    expect(screen.getByText('Todavía no hay documentos aprobados')).toBeTruthy();
    expect(screen.getByText('Todavía no hay documentos aprobados con proveedor y total.')).toBeTruthy();
  });

  it('says the period is empty and still shows a period that has documents', async () => {
    api({
      30: insights({ received: 0, read: 0, untouched: 0, waiting: 0, failed: 0, withAlerts: 0 }),
      365: insights({
        days: 365,
        granularity: 'week',
        received: 1000,
        series: [
          { key: '2026-06-01', total: 40, amount: undefined, currency: undefined },
          { key: '2026-06-08', total: 55, amount: undefined, currency: undefined },
        ],
      }),
    });
    renderWithProviders(<InsightsPage />);
    expect(await screen.findByTestId('insights-empty')).toBeTruthy();
    expect(screen.getByText('No se recibieron documentos en este período.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '1 año' }));
    await waitFor(() => expect(kpi('received')).toBe('1.000'));
  });

  it('shows the error and retries instead of sample figures', async () => {
    let fail = true;
    installFetch((c) => {
      if (c.url.pathname !== '/api/arconte/insights') return undefined;
      return fail ? problem(500, 'El servidor no respondió.', 'INTERNAL') : json(insights());
    });
    renderWithProviders(<InsightsPage />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Ocurrió un error en el servidor. Intentá de nuevo.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(kpi('received')).toBe('214'));
  });

  it('does not render Precios de compra in core Estadísticas', async () => {
    api({ 30: insights() });
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    expect(screen.queryByRole('button', { name: 'Precios de compra' })).toBeNull();
    expect(screen.queryByText(/Precios de compra/)).toBeNull();
  });
});
