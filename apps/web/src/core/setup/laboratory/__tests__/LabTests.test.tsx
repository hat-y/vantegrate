// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LabVerdictReason } from '@vantegrate/api-types';
import type { LabTestCaseDto, LabTestDetailDto, LabTestDto, LabTrialDto, LabVersionResultDto } from '@vantegrate/api-types';
import { LabTryArcontePage } from '../LabTryArcontePage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
}));

const PATH = '/setup/laboratorio/agentes';
const USED = 'google/gemini-3.1-flash-lite';
const TRIED = 'openai/gpt-mini';
const at = (query: string) => window.history.replaceState(null, '', `${PATH}?agente=arconte-reading${query}`);

const test_ = (over: Partial<LabTestDto> = {}): LabTestDto =>
  ({
    id: 't1',
    usedModel: USED,
    triedModel: TRIED,
    group: 'reserved',
    status: 'finished',
    verdict: 'better',
    reason: 'wins-more',
    cases: 32,
    invoices: 30,
    readingsDone: 180,
    readingsTotal: 180,
    costMicroUsd: 420_000,
    unknownCosts: 0,
    maxCostCents: 500,
    createdAt: '2026-12-20T15:00:00Z',
    ...over,
  }) as LabTestDto;
const running = (over: Partial<LabTestDto> = {}) =>
  test_({ status: 'running' as never, verdict: undefined, reason: undefined, readingsDone: 84, ...over });

const version = (over: Partial<LabVersionResultDto> = {}): LabVersionResultDto => ({
  model: USED,
  passed: 27,
  readings: 90,
  connectionErrors: 0,
  sentToReview: 4,
  silentErrors: 0,
  silentInvoices: 0,
  silentUpperPerMille: 95,
  medianCostMicroUsd: 1234,
  medianLatencyMs: 4200,
  slowLatencyMs: 9100,
  ...over,
});

const testCase = (over: Partial<LabTestCaseDto> = {}): LabTestCaseDto => ({
  id: 'c1',
  fileName: 'a.pdf',
  supplierName: 'Corralón Norte',
  documentType: 'Factura',
  letter: 'A',
  pointOfSale: '0001',
  documentNumber: '00001234',
  severe: false,
  usedPassed: 3,
  usedRead: 3,
  triedPassed: 1,
  triedRead: 3,
  usedFailed: [],
  triedFailed: ['totalAmount', 'cae'],
  ...over,
});

const result = (over: Partial<LabTestDetailDto> = {}): LabTestDetailDto => ({
  summary: test_(),
  comparable: 30,
  won: 5,
  lost: 2,
  marginPoints: 10,
  used: version(),
  tried: version({ model: TRIED, passed: 28, silentErrors: 2, silentInvoices: 1, silentUpperPerMille: 149, medianCostMicroUsd: undefined }),
  fields: [
    { field: 'totalAmount', used: 0, tried: 4, serious: true, onlyInforms: false },
    { field: 'buyerName', used: 2, tried: 1, serious: false, onlyInforms: true },
    { field: 'lines', used: 1, tried: 0, serious: false, onlyInforms: false },
  ],
  cases: [
    testCase({ seriousConfirmed: false }),
    testCase({ id: 'c2', supplierName: 'Ferretería Sur', usedPassed: 0, triedPassed: 3, usedFailed: ['lines'], triedFailed: [] }),
    testCase({ id: 'c3', supplierName: 'Maderas Este', usedPassed: 1, triedPassed: 2, usedFailed: ['lines'], triedFailed: ['lines'] }),
  ],
  ...over,
});

const trial = (tried: boolean, number: number, total: string, over: Partial<LabTrialDto> = {}): LabTrialDto => ({
  tried,
  number,
  passed: total === '100.00',
  fields: [
    { field: 'supplierName', value: 'Corralón Norte' },
    { field: 'totalAmount', value: total },
    { field: 'currency', value: 'ARS' },
  ],
  lines: [{ lineNumber: 1, description: 'Cemento', quantity: '1.0000', amount: total }],
  failed: total === '100.00' ? [] : ['totalAmount'],
  ...over,
});
const invoice = {
  summary: testCase(),
  expected: [
    { field: 'supplierName', value: 'Corralón Norte' },
    { field: 'totalAmount', value: '100.00' },
    { field: 'currency', value: 'ARS' },
  ],
  expectedLines: [{ lineNumber: 1, description: 'Cemento', quantity: '1.0000', amount: '100.00' }],
  trials: [
    trial(false, 1, '100.00'),
    trial(false, 2, '100.00'),
    trial(false, 3, '100.00'),
    trial(true, 1, '100.00'),
    trial(true, 2, '900.00'),
    trial(true, 3, '100.00', { passed: undefined, fields: [], lines: [], failed: [], error: 'El modelo no contestó.' }),
    trial(false, 4, '100.00'),
    trial(true, 4, '700.00'),
  ],
};

const settingsPage = {
  settings: { monthlyCapCents: 4000, warnAtPercent: 80, maxTestCents: 500, marginPoints: 10 },
  credentials: [],
  costMicroUsd: 0,
  unknownCostUses: 0,
};
const caseList = (improve: number, reserved: number) => ({
  cases: [
    ...Array.from({ length: improve }, (_, i) => ({ id: `i${i}`, group: 'improve' })),
    ...Array.from({ length: reserved }, (_, i) => ({ id: `r${i}`, group: 'reserved' })),
  ],
  improveInvoices: improve,
  reservedInvoices: reserved,
});

type Sent = { method: string; url: string; body?: Record<string, unknown> };
type Reply = { status?: number; body: unknown };
function open(routes: Record<string, (sent: Sent) => Reply> = {}) {
  const sent: Sent[] = [];
  const all: Record<string, (s: Sent) => Reply> = {
    'GET /agents': () => ({ body: [{ key: 'arconte-reading', models: [{ model: USED }] }] }),
    'GET /models': () => ({
      body: {
        source: 'openrouter',
        fetchedAt: '2026-12-26T00:00:00Z',
        models: [
          { id: USED, name: 'Gemini Lite', inputPriceDisplay: 'US$ 0,10', outputPriceDisplay: 'US$ 0,40' },
          { id: TRIED, name: 'GPT Mini', inputPriceDisplay: 'US$ 0,20', outputPriceDisplay: 'US$ 0,80' },
        ],
      },
    }),
    'GET /settings': () => ({ body: settingsPage }),
    'GET /cases': () => ({ body: caseList(4, 30) }),
    'GET /tests': () => ({ body: { tests: [] } }),
    'GET /tests/t1': () => ({ body: result() }),
    ...routes,
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? 'GET',
      url: url.replace('/api/setup/lab', ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    sent.push(call);
    const route = all[`${call.method} ${call.url}`] ?? all[`${call.method} ${call.url.split('?')[0]}`];
    if (!route) return new Response('{"code":"NOT_FOUND"}', { status: 404 });
    const reply = route(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LabTryArcontePage />
    </QueryClientProvider>,
  );
  return {
    sent,
    posts: () => sent.filter((s) => s.method !== 'GET'),
    gets: (url: string) => sent.filter((s) => s.method === 'GET' && s.url === url).length,
  };
}

const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name });
const click = async (name: string | RegExp) => fireEvent.click(await button(name));
const input = (label: string) => screen.findByLabelText<HTMLInputElement>(label);
const type = async (label: string, value: string) => fireEvent.change(await input(label), { target: { value } });
const dialog = () => screen.findByRole('dialog');
const newTest = async () => {
  await click('Nueva prueba');
  return within(await dialog());
};
const pickModel = async (id = TRIED) => {
  await screen.findByRole('option', { name: /GPT Mini/ });
  await type('Modelo a probar', id);
};
const rowText = (table: HTMLElement, name: RegExp) => within(table).getByRole('row', { name }).textContent;

beforeEach(() => at('&vista=pruebas'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  vi.unstubAllGlobals();
});

describe('Laboratorio › Pruebas', () => {
  it('has a third tab, kept in the address so «Atrás» works', async () => {
    at('');
    open();
    fireEvent.click(await screen.findByRole('tab', { name: 'Pruebas' }));
    expect(window.location.search).toBe('?agente=arconte-reading&vista=pruebas');
    expect(await screen.findByText('Todavía no hay pruebas')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Probar' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('lists each test with its result, and the progress of the one running', async () => {
    const tests = [
      running({ id: 't5' }),
      test_({ id: 't1' }),
      test_({ id: 't2', verdict: 'worse' as never, group: 'improve' as never, costMicroUsd: 0, unknownCosts: 3 }),
      test_({ id: 't3', verdict: 'no-difference' as never }),
      test_({ id: 't4', verdict: 'undecided' as never, costMicroUsd: 2000 }),
    ];
    open({ 'GET /tests': () => ({ body: { tests } }) });
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    await within(table).findAllByText('GPT Mini');
    const rows = within(table).getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows[0]).toContain('En curso · 84 de 180 lecturas');
    expect(rows[1]).toBe('GPT MiniContra Gemini LiteConvieneReservados20/12/2026180US$ 0,42');
    expect(rows[2]).toContain('Para mejorar');
    expect(rows[2]).toContain('Sin costo informado');
    expect(rows[2]).not.toContain('US$ 0,00');
    expect(rows[2]).toContain('No conviene');
    expect(rows[3]).toContain('Sin diferencia comprobada');
    expect(rows[4]).toContain('Menos de US$ 0,01');
    expect(rows[4]).toContain('Todavía no se puede decidir');
    fireEvent.click(within(table).getAllByRole('button', { name: 'GPT Mini' })[1]);
    expect(window.location.search).toContain('vista=pruebas&prueba=t1');
  });

  it('starts a test with the model, the group and the maximum in cents, and opens it', async () => {
    const { posts } = open({
      'POST /tests': () => ({ status: 201, body: running() }),
      'GET /tests/t1': () => ({ body: result({ summary: running() }) }),
    });
    const modal = await newTest();
    await pickModel();
    expect((await input('Máximo (US$)')).value).toBe('5,00');
    expect(await modal.findByText('Va a hacer 180 lecturas, y algunas más si hay que confirmar un error grave.')).toBeTruthy();
    await type('Máximo (US$)', '2,5');
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    await screen.findByRole('button', { name: 'Frenar' });
    expect(posts()).toEqual([
      { method: 'POST', url: '/tests', body: { model: TRIED, group: 'reserved', maxCostCents: 250 } },
    ]);
    expect(window.location.search).toContain('prueba=t1');
  });

  it('lets the model in use be tried, named as a check', async () => {
    open();
    await newTest();
    expect(await screen.findByRole('option', { name: 'Gemini Lite, el de hoy, para comprobar' })).toBeTruthy();
  });

  it.each([
    ['0,05', 'El mínimo es US$ 0,10.'],
    ['5,01', 'El máximo por prueba es US$ 5,00, según Ajustes.'],
    ['mucho', 'Ingresá un monto válido, por ejemplo 5,00.'],
  ])('refuses a maximum of «%s» without asking the server', async (value, message) => {
    const { posts } = open();
    const modal = await newTest();
    await pickModel();
    await waitFor(async () => expect((await input('Máximo (US$)')).value).toBe('5,00'));
    await type('Máximo (US$)', value);
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    expect(await modal.findByText(message)).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('warns that few invoices, or the ones to improve, cannot recommend a change', async () => {
    open({ 'GET /cases': () => ({ body: caseList(40, 12) }) });
    const modal = await newTest();
    expect(
      await modal.findByText('Con 12 facturas vas a ver qué falla, pero para recomendar un cambio hacen falta 30.'),
    ).toBeTruthy();
    await type('Facturas', 'improve');
    expect(modal.getByText('Con las de «Para mejorar» vas a ver qué falla, pero no se puede recomendar un cambio.')).toBeTruthy();
    expect(modal.getByText(/Va a hacer 240 lecturas/)).toBeTruthy();
  });

  it('says nothing about that with 30 reserved invoices', async () => {
    open();
    const modal = await newTest();
    await modal.findByText(/Va a hacer 180 lecturas/);
    expect(modal.queryByText(/recomendar un cambio/)).toBeNull();
  });

  it('says a test is already running and leads to it', async () => {
    open({
      'GET /tests': () => ({ body: { tests: [running()] } }),
      'GET /tests/t1': () => ({ body: result({ summary: running() }) }),
    });
    await screen.findByText(/En curso/);
    const modal = await newTest();
    expect(await modal.findByText('Ya hay una prueba en curso.')).toBeTruthy();
    expect(modal.getByRole<HTMLButtonElement>('button', { name: 'Empezar prueba' }).disabled).toBe(true);
    fireEvent.click(modal.getByRole('button', { name: 'Verla' }));
    expect(window.location.search).toContain('prueba=t1');
  });

  it.each([
    [409, 'LAB_TEST_RUNNING', 'Ya hay una prueba corriendo.', null],
    [409, 'LAB_NO_CASES', 'No hay casos en ese grupo.', 'Ir a Casos'],
    [409, 'LAB_KEY_UNAVAILABLE', 'No se puede usar la clave que paga las pruebas.', 'Ir a Ajustes'],
    [429, 'LAB_CAP_REACHED', 'Se llegó al tope del mes del Laboratorio.', 'Ir a Ajustes'],
  ])('%i %s is said with the way to solve it', async (status, code, detail, link) => {
    let tests: LabTestDto[] = [];
    open({
      'GET /tests': () => ({ body: { tests } }),
      'POST /tests': () => {
        tests = code === 'LAB_TEST_RUNNING' ? [running()] : [];
        return { status, body: { code, detail } };
      },
    });
    const modal = await newTest();
    await pickModel();
    await modal.findByText(/Va a hacer 180/);
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    if (code === 'LAB_TEST_RUNNING') {
      expect(await modal.findByRole('button', { name: 'Verla' })).toBeTruthy();
      return;
    }
    expect((await modal.findByRole('alert')).textContent).toContain(detail);
    if (link === 'Ir a Ajustes') {
      expect(modal.getByRole('link', { name: link }).getAttribute('href')).toBe('/setup/laboratorio/ajustes');
    } else {
      fireEvent.click(modal.getByRole('button', { name: link! }));
      expect(window.location.search).toContain('vista=casos');
    }
  });

  it('shows what the server refuses at its field', async () => {
    open({
      'POST /tests': () => ({
        status: 422,
        body: {
          code: 'VALIDATION_ERROR',
          errors: [
            { pointer: '/model', detail: 'Ese modelo ya no está.' },
            { pointer: '/maxCostCents', detail: 'Supera el máximo de Ajustes.' },
          ],
        },
      }),
    });
    const modal = await newTest();
    await pickModel();
    await modal.findByText(/Va a hacer 180/);
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    expect(await modal.findByText('Ese modelo ya no está.')).toBeTruthy();
    expect(modal.getByText('Supera el máximo de Ajustes.')).toBeTruthy();
  });

  it('shows the progress and the spend of a running test, and stops asking when it ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    at('&vista=pruebas&prueba=t1');
    let now = result({ summary: running() });
    const { gets } = open({ 'GET /tests/t1': () => ({ body: now }) });
    expect(await screen.findByText('84 de 180 lecturas')).toBeTruthy();
    expect(screen.getByText('Gastado US$ 0,42 de US$ 5,00')).toBeTruthy();
    expect(screen.getByRole<HTMLProgressElement>('progressbar').value).toBe(84);
    const stop = screen.getByRole('button', { name: 'Frenar' });
    stop.focus();
    now = result({ summary: running({ readingsDone: 90 }) });
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByText('90 de 180 lecturas')).toBeTruthy();
    expect(document.activeElement).toBe(stop);
    // A hidden page does not ask.
    focusManager.setFocused(false);
    const hidden = gets('/tests/t1');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gets('/tests/t1')).toBe(hidden);
    now = result();
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByRole('heading', { name: 'Conviene' })).toBeTruthy();
    const ended = gets('/tests/t1');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gets('/tests/t1')).toBe(ended);
  });

  it('asks before stopping', async () => {
    at('&vista=pruebas&prueba=t1');
    let now = result({ summary: running() });
    const { posts } = open({
      'GET /tests/t1': () => ({ body: now }),
      'POST /tests/t1/stop': () => {
        const summary = test_({ status: 'stopped' as never, verdict: 'undecided' as never, reason: 'not-finished' as never });
        now = result({ summary });
        return { body: summary };
      },
    });
    await click('Frenar');
    const modal = within(await dialog());
    expect(modal.getByText('Lo que ya se leyó se conserva.')).toBeTruthy();
    expect(posts()).toEqual([]);
    fireEvent.click(modal.getByRole('button', { name: 'Frenar' }));
    expect(await screen.findByRole('heading', { name: 'Todavía no se puede decidir' })).toBeTruthy();
    expect(screen.getByText('Frenada')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it('says it is stopping while the readings in flight end, and keeps asking until it has', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    at('&vista=pruebas&prueba=t1');
    let now = result({ summary: running() });
    open({
      'GET /tests/t1': () => ({ body: now }),
      'POST /tests/t1/stop': () => ({ body: running() }),
    });
    await click('Frenar');
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Frenar' }));
    expect(await screen.findByText('Frenando…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Frenar' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    now = result({
      summary: test_({ status: 'stopped' as never, verdict: 'undecided' as never, reason: 'not-finished' as never }),
    });
    await vi.advanceTimersByTimeAsync(3100);
    expect(await screen.findByRole('heading', { name: 'Todavía no se puede decidir' })).toBeTruthy();
  });

  const SENTENCES: Record<string, string> = {
    'serious-failure': 'En algunas facturas, el modelo probado se equivoca en datos graves más que el de hoy. Se confirmó leyéndolas varias veces más.',
    'loses-more': 'El modelo probado falla en bastantes más facturas de las que mejora.',
    'improve-group': 'Se usaron las facturas «Para mejorar»: sirven para ver qué falla. Para decidir, probá con las reservadas.',
    'not-finished': 'La prueba se cortó antes de terminar y no alcanza para decidir. Lo que quedó sin leer no cuenta como falla.',
    'connection-errors': 'Demasiadas lecturas no se pudieron hacer, y con las que quedaron no se puede decidir. Probá de nuevo.',
    'few-invoices': 'Se pudieron comparar menos de 30 facturas, y con tan pocas no se puede recomendar un cambio.',
    'wins-more': 'El modelo probado lee bien bastantes más facturas que el de hoy.',
    cheaper: 'Sale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (10 de cada 100 facturas).',
    'serious-to-review': 'En algunas facturas, el modelo probado tuvo errores graves más veces que el de hoy, pero no alcanza para confirmarlo. Miralas antes de cambiar.',
    'not-proven': 'Con estas facturas no se pudo comprobar que uno sea mejor que el otro. No quiere decir que sean iguales.',
  };

  it.each(Object.values(LabVerdictReason))('says why: %s', async (reason) => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /tests/t1': () => ({ body: result({ summary: test_({ reason }) }) }) });
    expect(await screen.findByText(SENTENCES[reason])).toBeTruthy();
  });

  it('puts the two versions side by side, never a silent error as a bare 0 % nor an unknown cost as zero', async () => {
    at('&vista=pruebas&prueba=t1');
    open();
    const table = await screen.findByRole('table', { name: 'Los dos modelos' });
    expect(rowText(table, /Facturas que pasan/)).toBe('Facturas que pasan27 de 3028 de 30');
    expect(rowText(table, /Errores graves que nadie revisaría/)).toBe(
      'Errores graves que nadie revisaríaNingunoPodría llegar hasta 9,5 % de las facturas2 lecturas, en 1 facturaPodría llegar hasta 14,9 % de las facturas',
    );
    expect(rowText(table, /Lecturas a revisar/)).toBe('Lecturas a revisar4 de 904 de 90');
    expect(rowText(table, /Costo por lectura/)).toBe('Costo por lecturaUS$ 0,0012Sin costo informado');
    expect(rowText(table, /Demora habitual/)).toBe('Demora habitual4,2 s4,2 s');
    expect(rowText(table, /Las más lentas/)).toBe('Las más lentas9,1 s9,1 s');
    expect(within(table).queryByRole('row', { name: /conexión/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/(^|[^\d,])0(,0)? %/);
  });

  it('adds the connection errors when there are any', async () => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /tests/t1': () => ({ body: result({ tried: version({ connectionErrors: 3 }) }) }) });
    const table = await screen.findByRole('table', { name: 'Los dos modelos' });
    expect(rowText(table, /Errores de conexión/)).toBe('Errores de conexión03');
  });

  it('lists the data that fail, the serious marked and the ones that only inform apart', async () => {
    at('&vista=pruebas&prueba=t1');
    open();
    const table = await screen.findByRole('table', { name: 'Datos que fallan' });
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['TotalGrave04', 'Renglones10']);
    const informs = screen.getByRole('table', { name: 'Datos que solo informan' });
    expect(rowText(informs, /Cliente/)).toBe('Cliente21');
  });

  it('lists the invoices in the order given, the lost, the won and the rest', async () => {
    at('&vista=pruebas&prueba=t1');
    open();
    const table = await screen.findByRole('table', { name: 'Facturas con fallas' });
    const rows = within(table).getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Corralón Norte');
    expect(rows[0]).toContain('La pierde');
    expect(rows[0]).toContain('Para mirar');
    expect(rows[0]).toContain('Total, CAE');
    expect(rows[1]).toContain('La gana');
    expect(rows[1]).not.toContain('Para mirar');
    expect(rows[2]).not.toMatch(/La pierde|La gana/);
    expect(screen.getByText('De 30 facturas comparadas, pierde 2 y gana 5.')).toBeTruthy();
    fireEvent.click(within(table).getByRole('button', { name: 'Corralón Norte' }));
    expect(window.location.search).toContain('prueba=t1&caso=c1');
  });

  it('says a confirmed serious failure as such', async () => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /tests/t1': () => ({ body: result({ cases: [testCase({ seriousConfirmed: true })] }) }) });
    const table = await screen.findByRole('table', { name: 'Facturas con fallas' });
    expect(rowText(table, /Corralón/)).toContain('Falla grave confirmada');
    expect(rowText(table, /Corralón/)).not.toContain('Para mirar');
  });

  it('shows of an invoice what it had to say against each reading, failing data first', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    open({
      'GET /tests/t1/cases/c1': () => ({ body: invoice }),
      'GET /cases/c1': () => ({ body: { contentType: 'application/pdf', summary: { fileName: 'a.pdf' } } }),
    });
    const table = await screen.findByRole('table', { name: 'Las tres lecturas' });
    const rows = within(table).getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows[0]).toBe('Total$ 100,00$ 100,00$ 100,00 (1 de 2)$ 900,00 · mal (1 de 2)');
    expect(rows[1]).toBe('ProveedorCorralón NorteCorralón NorteCorralón Norte');
    expect(screen.getByText('A prueba, lectura 3: El modelo no contestó.')).toBeTruthy();
    const confirmations = screen.getByRole('table', { name: 'Lecturas de confirmación' });
    expect(rowText(confirmations, /Total/)).toBe('Total$ 100,00$ 100,00$ 700,00 · mal');
    expect(within(confirmations).getAllByRole('row')).toHaveLength(2);
    expect((await screen.findByTitle('Documento a.pdf')).getAttribute('src')).toBe('/api/setup/lab/cases/c1/file');
  });

  it('of the confirmations shows only what failed, and says when nothing did', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    const trials = invoice.trials.map((t) => (t.number > 3 ? { ...t, passed: true, failed: [] } : t));
    open({ 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, trials } }) });
    expect(await screen.findByText('El error no se repitió.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Lecturas de confirmación' })).toBeNull();
  });

  it('says of each version in how many confirmations the lines were wrong', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    const [base] = invoice.trials;
    const trials = [4, 5].flatMap((number) => [
      { ...base, number, tried: false, passed: true, failed: [], error: undefined },
      { ...base, number, tried: true, passed: number === 5, failed: number === 4 ? ['lines'] : [], error: undefined },
    ]);
    open({ 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, trials: [...invoice.trials.slice(0, 1), ...trials] } }) });
    expect(await screen.findByText('A prueba: renglones mal en 1 de 2 lecturas.')).toBeTruthy();
    expect(screen.queryByText(/^El de hoy: renglones mal/)).toBeNull();
  });

  it('a confirmation that could not be understood is an error that repeated, never a clean one', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    const trials = invoice.trials.map((t) => {
      if (t.number <= 3) return t;
      return t.tried
        ? { ...t, passed: false, fields: [], failed: ['totalAmount'], error: 'La lectura no devolvió los datos.' }
        : { ...t, passed: true, failed: [] };
    });
    open({ 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, trials } }) });
    expect(await screen.findByText(/^A prueba, lectura \d+: La lectura no devolvió los datos\.$/)).toBeTruthy();
    expect(screen.queryByText('El error no se repitió.')).toBeNull();
  });

  it('shows no document when the case was deleted, and still what it had to say', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    open({ 'GET /tests/t1/cases/c1': () => ({ body: invoice }) });
    await screen.findByRole('table', { name: 'Las tres lecturas' });
    expect(screen.queryByTitle('Documento a.pdf')).toBeNull();
  });
});
