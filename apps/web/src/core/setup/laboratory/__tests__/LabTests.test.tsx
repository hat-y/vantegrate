// @vitest-environment jsdom
import React, { useInsertionEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LabVerdictReason } from '@vantegrate/api-types';
import type { LabTestCaseDto, LabTestEstimateDto, LabTestDetailDto, LabTestDto, LabTrialDto, LabVersionResultDto } from '@vantegrate/api-types';
import { useSearchParams } from 'next/navigation';
import { LabTryArcontePage } from '../LabTryArcontePage';

vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    router.listeners.add(listener);
    return () => router.listeners.delete(listener);
  };
  return {
    useRouter: () => ({ push: () => undefined }),
    usePathname: () => '/setup/laboratorio/agentes',
    /** As in Next: only who reads it is rendered again by a navigation of the router. */
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => router.query)),
  };
});
const router = vi.hoisted(() => ({ query: '', listeners: new Set<() => void>() }));

const PATH = '/setup/laboratorio/agentes';
const USED = 'google/gemini-3.1-flash-lite';
const TRIED = 'openai/gpt-mini';
const at = (query: string) => window.history.replaceState(null, '', `${PATH}?agente=arconte-reading${query}`);

/** What the server adds to a test of one model, unless the test says otherwise. */
const withModels = (t: LabTestDto): LabTestDto =>
  Object.assign({ casesFrom: 'group', models: [{ model: t.triedModel, verdict: t.verdict, reason: t.reason }] }, t);
const test_ = (over: Partial<LabTestDto> = {}): LabTestDto =>
  withModels({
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
  } as LabTestDto);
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

const testCase = (over: Partial<LabTestCaseDto> = {}): LabTestCaseDto => {
  const c = {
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
  usedLines: [],
  triedFailed: ['totalAmount', 'cae'],
  ...over,
  } as LabTestCaseDto;
  const { triedPassed: passed, triedRead: read, triedFailed: failed, seriousConfirmed } = c;
  return { ...c, models: over.models ?? [{ model: TRIED, passed, read, failed, lines: [], seriousConfirmed }] };
};

/** As the server: one result per model, and the fields of the first one repeated for an old web. */
const result = (over: Partial<LabTestDetailDto> = {}): LabTestDetailDto => {
  const d = {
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
  } as LabTestDetailDto;
  const { comparable, won, lost, used, tried, fields } = d;
  const { triedModel: model, verdict, reason } = d.summary;
  const one = verdict ? [{ model, verdict, reason: reason!, comparable, won, lost, used: used!, tried: tried!, fields }] : [];
  return { ...d, results: over.results ?? one };
};

const trial = (tried: boolean, number: number, total: string, over: Partial<LabTrialDto> = {}): LabTrialDto => ({
  model: tried ? TRIED : USED,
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
type Route = (sent: Sent) => Reply | Promise<Reply>;
const estimate = (over: Partial<LabTestEstimateDto> = {}): LabTestEstimateDto => ({
  cases: 30,
  invoices: 30,
  readings: 180,
  costMicroUsd: 850_000,
  models: [],
  overMaximum: false,
  overMonth: false,
  monthLeftMicroUsd: 40_000_000,
  invoicesForCheaper: 30,
  ...over,
});
/** The server's counting over the cases of `GET /cases`. */
const counted = (body: Record<string, unknown>, list: ReturnType<typeof caseList>) => {
  const models = body.models as string[];
  const cases = Array.isArray(body.caseIds)
    ? body.caseIds.length
    : list.cases.filter((c) => c.group === (body.group ?? 'reserved')).length;
  return estimate({
    cases,
    invoices: cases,
    readings: cases * (models.length + 1) * 3,
    models: [USED, ...models].map((model, i) => ({ model, inUse: i === 0, readings: cases * 3 })),
    invoicesForCheaper: models.length === 3 ? 39 : 30,
  });
};
/** The router of Next writes the address after it rendered the new page. */
function Address() {
  const query = useSearchParams().toString();
  useInsertionEffect(() => {
    if (query) window.history.pushState(null, '', `${PATH}?${query}`);
  }, [query]);
  return null;
}

function open(routes: Record<string, Route> = {}) {
  const sent: Sent[] = [];
  const all: Record<string, Route> = {
    'POST /tests/estimate': async (s) => {
      const list = (await all['GET /cases'](s)).body as ReturnType<typeof caseList>;
      return { body: counted(s.body!, list) };
    },
    'GET /api/auth/me': () => ({ body: { user: { permissions: ['tool.agent-lab:execute', 'tool.agent-lab-run:execute', 'tool.agent-lab-settings:execute'] } } }),
    'GET /agents': () => ({ body: [{ key: 'arconte-reading', models: [{ model: USED }] }] }),
    'GET /cases/reviews': () => ({ body: { reviews: [], reading: 0, toReview: 0 } }),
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
    const reply = await route(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Address />
      <LabTryArcontePage />
    </QueryClientProvider>,
  );
  return {
    sent,
    /** A link of the router to the same page. */
    follow: (query: string) =>
      act(() => {
        router.query = query;
        router.listeners.forEach((listener) => listener());
      }),
    /** What writes or spends; the estimate does neither. */
    posts: () => sent.filter((s) => s.method !== 'GET' && s.url !== '/tests/estimate'),
    estimates: () => sent.filter((s) => s.url === '/tests/estimate').map((s) => s.body),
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
const pickModel = async () => {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Modelo a probar' }));
  fireEvent.click(await screen.findByRole('option', { name: /^GPT Mini/ }));
};
const rowText = (table: HTMLElement, name: RegExp) => within(table).getByRole('row', { name }).textContent;
const headersOf = (table: HTMLElement) => within(table).getAllByRole('columnheader').map((h) => h.textContent);
const textsOf = (cell: HTMLElement) => [...cell.querySelectorAll('p')].map((text) => text.textContent);
const cellsOf = (table: HTMLElement, name: RegExp) =>
  within(within(table).getByRole('row', { name })).getAllByRole('cell');
/** A version's cell: how often it passed and, under it, what counts and what only informs. */
const versionsOf = (table: HTMLElement, name: RegExp) =>
  cellsOf(table, name)
    .slice(1)
    .map((cell) => [cell.textContent, textsOf(cell)]);
/** The cards of a narrow screen, one per invoice. */
const phone = () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
};
const invoiceCards = async () =>
  [...(await screen.findByRole('list', { name: 'Facturas con fallas' })).children] as HTMLElement[];

beforeEach(() => at('&vista=pruebas'));
afterEach(() => {
  router.query = '';
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

  it('goes back to the list with the link over the result', async () => {
    at('&vista=pruebas&prueba=t1');
    const { follow } = open({ 'GET /tests': () => ({ body: { tests: [test_()] } }) });
    await screen.findByRole('table', { name: 'Los dos modelos' });
    follow('agente=arconte-reading&vista=pruebas');
    expect(await screen.findByRole('table', { name: 'Pruebas' })).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Los dos modelos' })).toBeNull();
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
    expect(rows[1]).toBe('GPT MiniContra Gemini LiteConvienePara decidir20/12/2026180US$ 0,42');
    expect(rows[2]).toContain('Para ajustar');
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
    fireEvent.click(await screen.findByRole('combobox', { name: 'Modelo a probar' }));
    expect(await screen.findByRole('option', { name: /^Gemini LiteEl de hoy, para comprobar/ })).toBeTruthy();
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
    expect(modal.getByText('Con las de «Para ajustar» vas a ver qué falla, pero no se puede recomendar un cambio.')).toBeTruthy();
    expect(await modal.findByText(/Va a hacer 240 lecturas/)).toBeTruthy();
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

  it('says only once that nothing is left of the month when the start is refused for that', async () => {
    open({
      'POST /tests/estimate': () => ({ body: estimate({ monthLeftMicroUsd: 0, overMonth: true }) }),
      'POST /tests': () => ({ status: 429, body: { code: 'LAB_CAP_REACHED', detail: 'Se llegó al tope del mes del Laboratorio.' } }),
    });
    const modal = await newTest();
    await pickModel();
    expect(await modal.findByText(/No queda nada para gastar este mes/)).toBeTruthy();
    fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
    expect(await modal.findByRole('alert')).toBeTruthy();
    expect(modal.queryByText(/No queda nada para gastar este mes/)).toBeNull();
    expect(modal.getAllByRole('link', { name: 'Ir a Ajustes' })).toHaveLength(1);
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

  it('shows a plain sentence for a verdict or a reason that a newer server sends', async () => {
    at('&vista=pruebas&prueba=t1');
    const summary = test_({ verdict: 'much-better' as never, reason: 'new-rule' as never });
    open({ 'GET /tests': () => ({ body: { tests: [summary] } }), 'GET /tests/t1': () => ({ body: result({ summary }) }) });
    expect(await screen.findByRole('heading', { name: 'Resultado nuevo' })).toBeTruthy();
    expect(screen.getByText('Esta pantalla todavía no sabe explicar este resultado. Actualizá la página.')).toBeTruthy();
  });

  const SENTENCES: Record<string, string> = {
    'serious-failure': 'En algunas facturas, el modelo probado se equivoca en datos graves más que el de hoy. Se confirmó leyéndolas varias veces más.',
    'loses-more': 'El modelo probado falla en bastantes más facturas de las que mejora.',
    'improve-group': 'Se usaron las facturas «Para ajustar»: sirven para ver qué falla. Para recomendar un cambio, probá con las «Para decidir».',
    'not-finished': 'La prueba se cortó antes de terminar y no alcanza para decidir. Lo que quedó sin leer no cuenta como falla.',
    'connection-errors': 'Demasiadas lecturas no se pudieron hacer, y con las que quedaron no se puede decidir. Probá de nuevo.',
    'few-invoices': 'Se pudieron comparar menos de 30 facturas, y con tan pocas no se puede recomendar un cambio.',
    'wins-more': 'El modelo probado lee bien bastantes más facturas que el de hoy.',
    cheaper: 'Sale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (10 de cada 100 facturas).',
    'serious-to-review': 'En algunas facturas, el modelo probado tuvo errores graves más veces que el de hoy, pero no alcanza para confirmarlo. Miralas antes de cambiar.',
    'not-proven': 'Con estas facturas no se pudo comprobar que uno sea mejor que el otro. No quiere decir que sean iguales.',
    'picked-cases': 'Se probó con facturas elegidas, y elegirlas cambia el resultado: sirve para ver qué falla. Para recomendar un cambio, probá con todas las «Para decidir».',
    'key-unavailable': 'La clave que paga las pruebas dejó de funcionar y la prueba se cortó antes de terminar.',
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
    expect(rows[1]).toContain('La gana');
    expect(rows[1]).not.toContain('Para mirar');
    expect(rows[2]).not.toMatch(/La pierde|La gana/);
    expect(screen.getByText('De 30 facturas comparadas, pierde 2 y gana 5.')).toBeTruthy();
    fireEvent.click(within(table).getByRole('button', { name: 'Corralón Norte' }));
    expect(window.location.search).toContain('prueba=t1&caso=c1');
  });

  it('puts in a column per version how often it passed and the data it failed', async () => {
    at('&vista=pruebas&prueba=t1');
    open();
    const table = await screen.findByRole('table', { name: 'Facturas con fallas' });
    expect(headersOf(table)).toEqual(['Factura', 'Qué pasó', 'El de hoy', 'A prueba']);
    expect(versionsOf(table, /Corralón/)).toEqual([
      ['3 de 3', []],
      ['1 de 3Total · CAE', ['Total · CAE']],
    ]);
    expect(versionsOf(table, /Ferretería/)).toEqual([
      ['0 de 3Renglones', ['Renglones']],
      ['3 de 3', []],
    ]);
    expect(versionsOf(table, /Maderas/)).toEqual([
      ['1 de 3Renglones', ['Renglones']],
      ['2 de 3Renglones', ['Renglones']],
    ]);
  });

  it('tells the data that only inform when every reading passed', async () => {
    at('&vista=pruebas&prueba=t1');
    open({
      'GET /tests/t1': () => ({
        body: result({ cases: [testCase({ usedPassed: 1, usedFailed: ['lines'], triedPassed: 3, triedFailed: ['lines'] })] }),
      }),
    });
    const table = await screen.findByRole('table', { name: 'Facturas con fallas' });
    expect(versionsOf(table, /Corralón/).map(([, data]) => data)).toEqual([['Renglones'], ['Solo informa: Renglones']]);
  });

  const failing = (used: Partial<LabTestCaseDto>, tried: { passed?: number; failed: string[]; lines?: string[] }) => {
    const { passed = 1, failed, lines } = tried;
    return testCase({ usedPassed: 1, ...used, models: [{ model: TRIED, passed, read: 3, failed, lines: lines! }] });
  };
  const show = async (c: LabTestCaseDto, over: Partial<LabTestDetailDto> = {}) => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /tests/t1': () => ({ body: result({ cases: [c], ...over }) }) });
    const table = await screen.findByRole('table', { name: 'Facturas con fallas' });
    return versionsOf(table, /Corralón/).map(([, texts]) => texts);
  };
  const mixed = () =>
    failing(
      {
        usedFailed: ['currency', 'buyerName', 'lines'],
        usedLines: ['quantity', 'unitPrice', 'vatRate', 'amount', 'description', 'code', 'unit'],
      },
      { failed: ['lines'], lines: ['missing', 'extra'] },
    );

  it('says in one text what counts, with what of the lines, and apart what only informs', async () => {
    expect(await show(mixed())).toEqual([
      [
        'Moneda · Renglones: cantidad, precio unitario, IVA e importe',
        'Solo informa: Cliente · Renglones: descripción, código y unidad',
      ],
      ['Renglones: faltan y sobran'],
    ]);
  });

  it.each([
    [['missing'], 'Renglones: faltan'],
    [['extra'], 'Renglones: sobran'],
    [['quantity', 'vatRate'], 'Renglones: cantidad e IVA'],
    [['vatRate', 'amount'], 'Renglones: IVA e importe'],
    [['code'], 'Solo informa: Renglones: código'],
  ])('tells the lines %s as «%s»', async (lines, text) => {
    expect((await show(failing({}, { failed: ['lines'], lines })))[1]).toEqual([text]);
  });

  it('says everything only informs when every reading of that version passed', async () => {
    const c = failing(
      {},
      { passed: 3, failed: ['cae', 'lines'], lines: ['quantity', 'description'] },
    );
    expect((await show(c))[1]).toEqual(['Solo informa: CAE · Renglones: cantidad y descripción']);
  });

  it('says plain «Renglones» without detail, where the result says they count', async () => {
    const c = failing({ usedFailed: ['lines'], usedLines: [] }, { failed: ['lines'], lines: [] });
    expect(await show(c)).toEqual([['Renglones'], ['Renglones']]);
    cleanup();
    const informs = [{ field: 'lines', used: 1, tried: 1, serious: false, onlyInforms: true }];
    expect(await show(c, { fields: informs })).toEqual([['Solo informa: Renglones'], ['Solo informa: Renglones']]);
  });

  it('shows a test of a server that does not say what of the lines failed', async () => {
    const c = failing({ usedFailed: ['lines'] }, { failed: ['lines'] });
    delete (c as Partial<LabTestCaseDto>).usedLines;
    delete (c.models[0] as { lines?: string[] }).lines;
    expect(await show(c)).toEqual([['Renglones'], ['Renglones']]);
  });

  it('says the same about the lines on a phone', async () => {
    at('&vista=pruebas&prueba=t1');
    phone();
    open({ 'GET /tests/t1': () => ({ body: result({ cases: [mixed()] }) }) });
    const [card] = await invoiceCards();
    expect(card.textContent).toContain(
      'El de hoy: 1 de 3Moneda · Renglones: cantidad, precio unitario, IVA e importe' +
        'Solo informa: Cliente · Renglones: descripción, código y unidad' +
        'A prueba: 1 de 3Renglones: faltan y sobran',
    );
  });

  it('says on a phone, per version, everything the table says', async () => {
    at('&vista=pruebas&prueba=t1');
    phone();
    open();
    const [lost, won] = await invoiceCards();
    expect(within(lost).getByRole('button', { name: 'Corralón Norte' })).toBeTruthy();
    expect(lost.textContent).toContain('0001-00001234');
    expect(lost.textContent).toContain('La pierdePara mirar');
    expect(lost.textContent).toContain('El de hoy: 3 de 3A prueba: 1 de 3Total · CAE');
    expect(won.textContent).toContain('El de hoy: 0 de 3RenglonesA prueba: 3 de 3');
  });

  describe('the lines of an invoice', () => {
    const line = (lineNumber: number, over = {}) => ({
      lineNumber,
      description: `Producto ${lineNumber}`,
      quantity: '2.0000',
      unitPrice: '50.00',
      vatRate: '21.00',
      amount: '100.00',
      ...over,
    });
    const expectedLines = [line(1), line(2), line(3)];
    const read = (tried: boolean, number: number, lines: unknown[]) => trial(tried, number, '100.00', { lines: lines as never });
    const show = async (...trials: LabTrialDto[]) => {
      at('&vista=pruebas&prueba=t1&caso=c1');
      open({ 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, expectedLines, trials } }) });
      return screen.findByRole('table', { name: 'Renglones' });
    };
    const right = [1, 2, 3].map((n) => read(false, n, expectedLines));
    const row = (table: HTMLElement, name: RegExp) => [
      within(table).getByRole('row', { name }).querySelector('th')!.textContent,
      ...cellsOf(table, name).map((c) => c.textContent),
    ];

    it('compares in one table only the lines some reading said otherwise, datum by datum', async () => {
      const wrong = [line(1), line(2, { vatRate: '0', amount: '90.00', description: 'Prod. 2' }), line(3)];
      const table = await show(...right, read(true, 1, wrong), read(true, 2, wrong), read(true, 3, expectedLines));
      expect(headersOf(table)).toEqual(['Tenía que decir', 'El de hoy', 'A prueba']);
      expect(within(table).getAllByRole('row')).toHaveLength(2);
      const [should, used, tried] = row(table, /Producto 2/);
      expect(should).toMatch(/^2\. Producto 2/);
      expect(should).toContain('IVA 21 %');
      expect(used).toBe('Igual');
      expect(tried).toContain('2 de 3');
      expect(tried).toContain('Descripción: Prod. 2 (solo informa)');
      expect(tried).toContain('IVA: 0 % · mal');
      expect(tried).toMatch(/Importe: \$\s90,00 · mal/);
      expect(tried).not.toContain('Cantidad');
      expect(tried).toContain('1 de 3: Igual');
      expect(screen.getByText('2 de 3 renglones salieron iguales en todas las lecturas.')).toBeTruthy();
    });

    it('takes as equal two writings of the same number', async () => {
      const same = [line(1, { quantity: '2', vatRate: '21', amount: '100' }), line(2), line(3, { code: 'X' })];
      const table = await show(...right, ...[1, 2, 3].map((n) => read(true, n, same)));
      expect(within(table).getAllByRole('row')).toHaveLength(2);
      expect(row(table, /Producto 3/)[2]).toBe('Código: X (solo informa)');
    });

    it('says the lines that were not read and the ones that are not on the paper', async () => {
      const table = await show(
        ...[1, 2, 3].map((n) => read(false, n, [line(1), line(2)])),
        ...[1, 2, 3].map((n) => read(true, n, [...expectedLines, line(4)])),
      );
      expect(row(table, /Producto 3/).slice(1)).toEqual(['No lo leyó · mal', 'Igual']);
      const [should, used, tried] = row(table, /^4\./);
      expect(should).toBe('4. No lo trae');
      expect(used).toBe('Igual');
      expect(tried).toContain('Producto 4');
      expect(tried).toContain('· mal');
    });

    it('says in one line that every reading agreed', async () => {
      at('&vista=pruebas&prueba=t1&caso=c1');
      const trials = [...right, ...[1, 2, 3].map((n) => read(true, n, expectedLines))];
      open({ 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, expectedLines, trials } }) });
      expect(await screen.findByText('Los 3 renglones salieron iguales en todas las lecturas.')).toBeTruthy();
      expect(screen.queryByRole('table', { name: 'Renglones' })).toBeNull();
    });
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

const THIRD = 'anthropic/claude-haiku';
const FOURTH = 'meta/llama';
const catalogue = () => ({
  body: {
    source: 'openrouter',
    fetchedAt: '2026-12-26T00:00:00Z',
    models: [
      [USED, 'Gemini Lite'],
      [TRIED, 'GPT Mini'],
      [THIRD, 'Claude Haiku'],
      [FOURTH, 'Llama'],
    ].map(([id, name]) => ({ id, name, inputPriceDisplay: 'US$ 0,10', outputPriceDisplay: 'US$ 0,40' })),
  },
});
const NAMES: Record<string, string> = {
  [USED]: 'Gemini Lite',
  [TRIED]: 'GPT Mini',
  [THIRD]: 'Claude Haiku',
  [FOURTH]: 'Llama',
};
const listOf = async (label: string) => {
  fireEvent.click(await screen.findByRole('combobox', { name: label }));
  const list = within(screen.getByRole('listbox'));
  await list.findAllByRole('option', { name: /Claude Haiku|Llama/ });
  return list.getAllByRole('option');
};
const choose = async (label: string, value: string) => {
  await listOf(label);
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${NAMES[value]}`) }));
};
const startIt = async (modal: ReturnType<typeof within>) => {
  await modal.findByText(/Va a hacer/);
  fireEvent.click(modal.getByRole('button', { name: 'Empezar prueba' }));
};
const created = () => ({ status: 201, body: running() });
const optionsOf = async (label: string) => {
  const ids = (await listOf(label)).map((o) => Object.keys(NAMES).find((id) => o.textContent?.startsWith(NAMES[id])));
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'Escape' });
  return ids;
};

describe('Laboratorio › Nueva prueba con varios modelos y otros casos', () => {
  it('sends up to three different models in the order chosen', async () => {
    const { posts } = open({ 'GET /models': catalogue, 'POST /tests': created });
    const modal = await newTest();
    expect(modal.queryByRole('button', { name: /^Quitar/ })).toBeNull();
    await choose('Modelo a probar', THIRD);
    fireEvent.click(modal.getByRole('button', { name: 'Agregar otro modelo' }));
    expect(await optionsOf('Segundo modelo')).toEqual([USED, TRIED, FOURTH]);
    await choose('Segundo modelo', TRIED);
    fireEvent.click(modal.getByRole('button', { name: 'Agregar otro modelo' }));
    await choose('Tercer modelo', FOURTH);
    expect(modal.queryByRole('button', { name: 'Agregar otro modelo' })).toBeNull();
    expect(await optionsOf('Modelo a probar')).toEqual([USED, THIRD]);
    await startIt(modal);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ models: [THIRD, TRIED, FOURTH], group: 'reserved', maxCostCents: 500 });
  });

  it('removes a model that was added', async () => {
    const { posts } = open({ 'GET /models': catalogue, 'POST /tests': created });
    const modal = await newTest();
    await choose('Modelo a probar', THIRD);
    fireEvent.click(modal.getByRole('button', { name: 'Agregar otro modelo' }));
    await choose('Segundo modelo', TRIED);
    fireEvent.click(modal.getByRole('button', { name: 'Quitar el primer modelo' }));
    expect(modal.queryByLabelText('Segundo modelo')).toBeNull();
    expect((await input('Modelo a probar')).value).toBe('GPT Mini');
    await startIt(modal);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ model: TRIED, group: 'reserved', maxCostCents: 500 });
  });

  it.each([
    ['reserved', { group: 'reserved' }],
    ['improve', { group: 'improve' }],
    ['failed', { fromTestId: 't8' }],
  ])('for «%s» sends its field and only that one', async (kind, field) => {
    const tests = [running({ id: 't9' }), test_({ id: 't8' })];
    const { posts, estimates } = open({ 'GET /tests': () => ({ body: { tests: [tests[1]] } }), 'POST /tests': created });
    const modal = await newTest();
    await pickModel();
    await type('Facturas', kind);
    if (kind === 'failed') {
      expect(modal.getByRole<HTMLButtonElement>('button', { name: 'Empezar prueba' }).disabled).toBe(true);
      await type('Prueba', 't8');
    }
    await waitFor(() => expect(estimates().at(-1)).toEqual({ models: [TRIED], ...field, maxCostCents: 500 }));
    await startIt(modal);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ model: TRIED, ...field, maxCostCents: 500 });
  });

  it('offers only the ended tests to take the failed ones from', async () => {
    open({ 'GET /tests': () => ({ body: { tests: [running({ id: 't9' }), test_({ id: 't8' })] } }) });
    await screen.findByText(/En curso/);
    await newTest();
    await type('Facturas', 'failed');
    const from = await input('Prueba');
    expect([...(from as unknown as HTMLSelectElement).options].map((o) => o.value).filter(Boolean)).toEqual(['t8']);
    expect(screen.getByRole('option', { name: '20/12/2026 · GPT Mini' })).toBeTruthy();
  });

  it('opens from Casos with the ones chosen there, and sends only their ids', async () => {
    at('&vista=casos');
    const { posts } = open({
      'GET /cases': () => ({
        body: {
          cases: ['k1', 'k2', 'k3'].map((id) => ({ id, group: 'improve', fileName: `${id}.pdf`, supplierName: id, copies: 1 })),
          improveInvoices: 3,
          reservedInvoices: 0,
        },
      }),
      'POST /tests': created,
    });
    const table = await screen.findByRole('table', { name: 'Casos' });
    fireEvent.click(await within(table).findByRole('checkbox', { name: 'Elegir k3' }));
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Elegir k1' }));
    await click('Probar estos');
    const modal = within(await dialog());
    expect((await input('Facturas')).value).toBe('chosen');
    expect(modal.getByRole('option', { name: 'Los 2 elegidos en Casos' })).toBeTruthy();
    await pickModel();
    expect(
      await modal.findByText('Con las facturas que elegiste vas a ver qué falla, pero no se puede recomendar un cambio.'),
    ).toBeTruthy();
    await startIt(modal);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ model: TRIED, caseIds: ['k1', 'k3'], maxCostCents: 500 });
    expect(window.location.search).toContain('vista=pruebas&prueba=t1');
  });

  it('says the failed ones cannot recommend a change either', async () => {
    open({ 'GET /tests': () => ({ body: { tests: [test_({ id: 't8' })] } }) });
    const modal = await newTest();
    await type('Facturas', 'failed');
    expect(
      await modal.findByText('Con las facturas que fallaron vas a ver qué falla, pero no se puede recomendar un cambio.'),
    ).toBeTruthy();
  });

  it('says when no case of the failed ones is left, and does not start', async () => {
    open({
      'GET /tests': () => ({ body: { tests: [test_({ id: 't8' })] } }),
      'POST /tests/estimate': () => ({ body: estimate({ cases: 0, invoices: 0, readings: 0, costMicroUsd: 0 }) }),
    });
    const modal = await newTest();
    await pickModel();
    await type('Facturas', 'failed');
    await type('Prueba', 't8');
    expect(await modal.findByText('No queda ningún caso de los que fallaron en esa prueba.')).toBeTruthy();
    expect(modal.getByRole<HTMLButtonElement>('button', { name: 'Empezar prueba' }).disabled).toBe(true);
  });

  const rowsFor = (n: number) => Array.from({ length: n }, (_, i) => ({ model: `m${i}`, inUse: i === 0, readings: 90 }));

  it('says how many invoices a cheaper one needs with that many models', async () => {
    open({ 'GET /models': catalogue, 'GET /cases': () => ({ body: caseList(0, 32) }) });
    const modal = await newTest();
    await choose('Modelo a probar', THIRD);
    await modal.findByText(/Va a hacer 192/);
    expect(modal.queryByText(/por ser más barato/)).toBeNull();
    fireEvent.click(modal.getByRole('button', { name: 'Agregar otro modelo' }));
    await choose('Segundo modelo', TRIED);
    fireEvent.click(modal.getByRole('button', { name: 'Agregar otro modelo' }));
    await choose('Tercer modelo', FOURTH);
    expect(
      await modal.findByText('Con 32 facturas y 3 modelos no se puede recomendar ninguno por ser más barato: hacen falta 39.'),
    ).toBeTruthy();
  });

  it('says how many it needs with one model too', async () => {
    open({ 'POST /tests/estimate': () => ({ body: estimate({ invoices: 32, invoicesForCheaper: 59, models: rowsFor(2) }) }) });
    const modal = await newTest();
    await pickModel();
    expect(
      await modal.findByText('Con 32 facturas no se puede recomendar un modelo por ser más barato: hacen falta 59.'),
    ).toBeTruthy();
  });

  it('says what it will likely cost, only once there is a model to try', async () => {
    open({ 'POST /tests/estimate': () => ({ body: estimate({ models: rowsFor(2) }) }) });
    const modal = await newTest();
    await modal.findByText(/Va a hacer 180/);
    expect(modal.queryByText(/US\$ 0,85/)).toBeNull();
    await pickModel();
    expect(await modal.findByText('Entre los dos modelos, unos US$ 0,85. Sin contar las confirmaciones.')).toBeTruthy();
    expect(modal.queryByText(/Pasa /)).toBeNull();
  });

  it('says that nobody knows the cost', async () => {
    open({ 'POST /tests/estimate': () => ({ body: estimate({ costMicroUsd: undefined, models: rowsFor(2) }) }) });
    const modal = await newTest();
    await pickModel();
    expect(await modal.findByText('No se sabe cuánto va a costar.')).toBeTruthy();
    expect(modal.queryByText(/US\$ 0,00/)).toBeNull();
  });

  it.each([
    [{ overMaximum: true }, 'Pasa el máximo: se va a frenar antes de terminar. Podés empezarla igual.'],
    [
      { overMonth: true, monthLeftMicroUsd: 500_000 },
      'Pasa lo que queda del mes (US$ 0,50): se va a frenar antes de terminar. Podés empezarla igual.',
    ],
  ])('warns when it passes %o and can still start', async (over, warning) => {
    const { posts } = open({
      'POST /tests/estimate': () => ({ body: estimate({ ...over, models: rowsFor(3) }) }),
      'POST /tests': created,
    });
    const modal = await newTest();
    await pickModel();
    expect(await modal.findByText(warning)).toBeTruthy();
    expect(modal.getByText('Entre los tres modelos, unos US$ 0,85. Sin contar las confirmaciones.')).toBeTruthy();
    await startIt(modal);
    await waitFor(() => expect(posts()).toHaveLength(1));
  });

  it('never lets an old answer of the estimate replace a newer one', async () => {
    let answerOld: (reply: Reply) => void = () => undefined;
    const { estimates } = open({
      'POST /tests/estimate': (s) =>
        s.body!.group === 'reserved'
          ? new Promise<Reply>((done) => (answerOld = done))
          : { body: estimate({ readings: 24 }) },
    });
    const modal = await newTest();
    await waitFor(() => expect(estimates().length).toBeGreaterThan(0));
    await type('Facturas', 'improve');
    await modal.findByText(/Va a hacer 24 lecturas/);
    answerOld({ body: estimate({ readings: 999 }) });
    await new Promise((done) => setTimeout(done, 50));
    expect(modal.queryByText(/999/)).toBeNull();
    expect(modal.getByText(/Va a hacer 24 lecturas/)).toBeTruthy();
  });

  it('drops the answers of an earlier form, also one that lands before the new form is asked', async () => {
    const answers: ((reply: Reply) => void)[] = [];
    const { estimates } = open({ 'POST /tests/estimate': () => new Promise<Reply>((done) => answers.push(done)) });
    const modal = await newTest();
    await waitFor(() => expect(answers).toHaveLength(1));
    // The clock of the form stands still: the changed form is not asked yet.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.change(screen.getByLabelText('Facturas'), { target: { value: 'improve' } });
      await act(async () => {
        answers[0]({ body: estimate({ readings: 999 }) });
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(estimates()).toHaveLength(1);
      expect(modal.queryByText(/999/)).toBeNull();
      expect(modal.getByText('Calculando…')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks once for a maximum typed letter by letter', async () => {
    const { estimates } = open();
    const modal = await newTest();
    await pickModel();
    await waitFor(() => expect(estimates().at(-1)).toMatchObject({ models: [TRIED], maxCostCents: 500 }));
    const before = estimates().length;
    for (const value of ['1', '12', '12,5']) await type('Máximo (US$)', value);
    await waitFor(() => expect(estimates().at(-1)).toMatchObject({ maxCostCents: 1250 }));
    expect(estimates()).toHaveLength(before + 1);
    expect(modal.getByRole('button', { name: 'Empezar prueba' })).toBeTruthy();
  });

  it('says when the estimate cannot be worked out, and can ask again', async () => {
    let fail = true;
    open({
      'POST /tests/estimate': () => (fail ? { status: 500, body: {} } : { body: estimate() }),
    });
    const modal = await newTest();
    expect(await modal.findByText('No se pudo calcular cuánto va a llevar.')).toBeTruthy();
    fail = false;
    fireEvent.click(modal.getByRole('button', { name: 'Reintentar' }));
    expect(await modal.findByText(/Va a hacer 180/)).toBeTruthy();
  });
});

const three = [
  { model: THIRD, verdict: 'better', reason: 'cheaper', passed: 29, failedTotal: 1 },
  { model: TRIED, verdict: 'better', reason: 'wins-more', passed: 28, failedTotal: 4 },
  { model: FOURTH, verdict: 'worse', reason: 'loses-more', passed: 20, failedTotal: 9 },
];
const threeSummary = test_({
  triedModel: THIRD,
  models: three.map(({ model, verdict, reason }) => ({ model, verdict, reason }) as never),
});
const threeResult = () =>
  result({
    summary: threeSummary,
    results: three.map((m, i) => ({
      model: m.model,
      verdict: m.verdict as never,
      reason: m.reason as never,
      comparable: 30,
      won: 5 - i,
      lost: i,
      used: version(),
      tried: version({ model: m.model, passed: m.passed }),
      fields: [{ field: 'totalAmount', used: 0, tried: m.failedTotal, serious: true, onlyInforms: false }],
    })),
    cases: [
      testCase({
        models: [
          { model: THIRD, passed: 3, read: 3, failed: [], lines: [] },
          { model: TRIED, passed: 1, read: 3, failed: ['cae'], lines: [], seriousConfirmed: false },
          { model: FOURTH, passed: 0, read: 3, failed: ['totalAmount'], lines: [], seriousConfirmed: true },
        ],
      }),
    ],
  });

describe('Laboratorio › una prueba de tres modelos', () => {
  it('lists the models with the result of each', async () => {
    open({ 'GET /models': catalogue, 'GET /tests': () => ({ body: { tests: [threeSummary] } }) });
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    await within(table).findByText('Claude Haiku');
    const results = within(within(table).getAllByRole('row')[1]).getAllByRole('listitem');
    expect(results.map((li) => li.textContent)).toEqual([
      'Claude HaikuConviene',
      'GPT MiniConviene',
      'LlamaNo conviene',
    ]);
    fireEvent.click(within(table).getByRole('button', { name: '3 modelos' }));
    expect(window.location.search).toContain('prueba=t1');
  });

  it('names all of them while it runs', async () => {
    const summary = { ...threeSummary, ...running({ models: three.map(({ model }) => ({ model })) }) };
    open({ 'GET /models': catalogue, 'GET /tests': () => ({ body: { tests: [summary] } }) });
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    expect(await within(table).findByRole('button', { name: 'Claude Haiku, GPT Mini, Llama' })).toBeTruthy();
    expect(within(table).getByText('En curso · 84 de 180 lecturas')).toBeTruthy();
  });

  it('says the verdict of each with its sentence, in the order given, and that the better ones were not compared', async () => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: threeResult() }) });
    const verdicts = await screen.findByRole('list', { name: 'Resultado de cada modelo' });
    await within(verdicts).findByText('Claude Haiku: Conviene');
    expect(within(verdicts).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Claude Haiku: ConvieneSale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (10 de cada 100 facturas).',
      'GPT Mini: ConvieneEl modelo probado lee bien bastantes más facturas que el de hoy.',
      'Llama: No convieneEl modelo probado falla en bastantes más facturas de las que mejora.',
    ]);
    expect(screen.getByText('Los que convienen no se compararon entre sí.')).toBeTruthy();
  });

  it('says once the sentence that several results in a row share', async () => {
    at('&vista=pruebas&prueba=t1');
    const all = threeResult();
    all.results[1].reason = all.results[0].reason;
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: all }) });
    const verdicts = await screen.findByRole('list', { name: 'Resultado de cada modelo' });
    await within(verdicts).findByText('Claude Haiku: Conviene');
    expect(within(verdicts).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Claude Haiku: Conviene',
      'GPT Mini: ConvieneSale más barato o tarda menos, y no lee peor de lo que aceptás arriesgar (10 de cada 100 facturas).',
      'Llama: No convieneEl modelo probado falla en bastantes más facturas de las que mejora.',
    ]);
  });

  it('names a verdict it does not know beside the ones it does', async () => {
    at('&vista=pruebas&prueba=t1');
    const all = threeResult();
    all.results[2].verdict = 'much-better' as never;
    all.results[2].reason = 'new-rule' as never;
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: all }) });
    const verdicts = await screen.findByRole('list', { name: 'Resultado de cada modelo' });
    await within(verdicts).findByText('Llama: Resultado nuevo');
    expect(within(verdicts).getAllByRole('listitem')[2].textContent).toBe(
      'Llama: Resultado nuevoEsta pantalla todavía no sabe explicar este resultado. Actualizá la página.',
    );
  });

  it('names a verdict it does not know in the list of tests', async () => {
    const models = [threeSummary.models[0], { model: TRIED, verdict: 'much-better', reason: 'new-rule' }];
    const summary = { ...threeSummary, models: models as never };
    open({ 'GET /models': catalogue, 'GET /tests': () => ({ body: { tests: [summary] } }) });
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    await within(table).findByText('Claude Haiku');
    const results = within(within(table).getAllByRole('row')[1]).getAllByRole('listitem');
    expect(results[1].textContent).toBe('GPT MiniResultado nuevo');
  });

  it('does not say that when only one is better', async () => {
    at('&vista=pruebas&prueba=t1');
    const all = threeResult();
    all.results[1].verdict = 'worse' as never;
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: all }) });
    await screen.findByRole('list', { name: 'Resultado de cada modelo' });
    expect(screen.queryByText('Los que convienen no se compararon entre sí.')).toBeNull();
  });

  it('puts one column for the one in use and one per model, with the data that fail and the invoices', async () => {
    at('&vista=pruebas&prueba=t1');
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: threeResult() }) });
    const table = await screen.findByRole('table', { name: 'Los modelos' });
    await within(table).findByRole('columnheader', { name: 'Claude Haiku' });
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent)).toEqual([
      'Medida',
      'El de hoy',
      'Claude Haiku',
      'GPT Mini',
      'Llama',
    ]);
    expect(rowText(table, /Facturas que pasan/)).toBe('Facturas que pasan27 de 3029 de 3028 de 3020 de 30');
    expect(rowText(screen.getByRole('table', { name: 'Datos que fallan' }), /Total/)).toBe('TotalGrave0149');
    const invoices = screen.getByRole('table', { name: 'Facturas con fallas' });
    const row = rowText(invoices, /Corralón/);
    expect(row).toContain('GPT Mini: La pierdePara mirar');
    expect(row).toContain('Llama: La pierdeFalla grave confirmada');
    expect(headersOf(invoices)).toEqual(['Factura', 'Qué pasó', 'El de hoy', 'Claude Haiku', 'GPT Mini', 'Llama']);
    expect(versionsOf(invoices, /Corralón/)).toEqual([
      ['3 de 3', []],
      ['3 de 3', []],
      ['1 de 3CAE', ['CAE']],
      ['0 de 3Total', ['Total']],
    ]);
    expect(screen.getByText(/GPT Mini: de 30 comparadas, pierde 1 y gana 4\./)).toBeTruthy();
  });

  it('labels each version of an invoice on a phone', async () => {
    at('&vista=pruebas&prueba=t1');
    phone();
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: threeResult() }) });
    const [card] = await invoiceCards();
    await within(card).findByText('Claude Haiku: 3 de 3');
    expect(card.textContent).toContain(
      'El de hoy: 3 de 3Claude Haiku: 3 de 3GPT Mini: 1 de 3CAELlama: 0 de 3Total',
    );
  });

  it('says what the one in use did against each model when it differs', async () => {
    at('&vista=pruebas&prueba=t1');
    const all = threeResult();
    all.results[2] = { ...all.results[2], comparable: 28, used: version({ passed: 25 }) };
    open({ 'GET /models': catalogue, 'GET /tests/t1': () => ({ body: all }) });
    const table = await screen.findByRole('table', { name: 'Los modelos' });
    await within(table).findByRole('columnheader', { name: 'Llama' });
    expect(rowText(table, /Facturas que pasan/)).toBe(
      'Facturas que pasan27 de 30 (contra Claude Haiku y GPT Mini)25 de 28 (contra Llama)29 de 3028 de 3020 de 28',
    );
  });

  it('shows of an invoice the readings of each model', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    const models = [THIRD, TRIED, FOURTH];
    const totals = ['100.00', '900.00', '700.00'];
    const trials = [
      trial(false, 1, '100.00'),
      ...models.map((model, i) => trial(true, 1, totals[i], { model })),
      trial(true, 2, '100.00', { model: FOURTH, passed: undefined, failed: [], error: 'El modelo no contestó.' }),
    ];
    const summary = testCase({ models: models.map((model) => ({ model, passed: 1, read: 1, failed: [], lines: [] })) });
    open({ 'GET /models': catalogue, 'GET /tests/t1/cases/c1': () => ({ body: { ...invoice, summary, trials } }) });
    const table = await screen.findByRole('table', { name: 'Las tres lecturas' });
    await within(table).findByRole('columnheader', { name: 'Claude Haiku' });
    expect(rowText(table, /Total/)).toBe('Total$ 100,00$ 100,00$ 100,00$ 900,00 · mal$ 700,00 · mal');
    expect(screen.getByText('Llama, lectura 2: El modelo no contestó.')).toBeTruthy();
  });

  it('leads to Ajustes when the key stopped working', async () => {
    at('&vista=pruebas&prueba=t1');
    const summary = test_({ status: 'stopped' as never, verdict: 'undecided' as never, reason: 'key-unavailable' as never });
    open({ 'GET /tests/t1': () => ({ body: result({ summary }) }) });
    expect((await screen.findByRole('link', { name: 'Ir a Ajustes' })).getAttribute('href')).toBe(
      '/setup/laboratorio/ajustes',
    );
  });

  it.each([
    ['chosen', 'Resultado · facturas elegidas', 'Elegidas'],
    ['failed', 'Resultado · facturas que habían fallado', 'Las que fallaron'],
  ])('says which cases a test of «%s» ones read', async (casesFrom, eyebrow, cell) => {
    const summary = test_({ casesFrom: casesFrom as never, group: undefined });
    open({
      'GET /tests': () => ({ body: { tests: [summary] } }),
      'GET /tests/t1': () => ({ body: result({ summary }) }),
    });
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    expect(within(table).getByRole('cell', { name: cell })).toBeTruthy();
    fireEvent.click(await within(table).findByRole('button', { name: 'GPT Mini' }));
    expect(await screen.findByText(eyebrow)).toBeTruthy();
  });
});

describe('Laboratorio › una prueba de instrucciones (S52, S53, S55)', () => {
  const CURRENCY = '- "moneda" es el código ISO. El signo "$" solo es ARS.';
  const instructions = { id: 'v1', name: 'Moneda en pesos' };
  const summary = (over: Partial<LabTestDto> = {}) =>
    test_({ instructions, triedModel: USED, models: [{ model: USED, verdict: 'better', reason: 'wins-more' }] as never, ...over });
  const detail = (over: Partial<LabTestDetailDto> = {}) => {
    const d = result({ summary: summary(), ...over });
    return {
      ...d,
      cases: d.cases.map((c) => ({ ...c, models: c.models.map((m) => ({ ...m, model: USED })) })),
      instructionsRules: { current: CURRENCY, tried: `${CURRENCY}\n- Los sellos no cuentan.` },
      results: d.results.map((r) => ({ ...r, model: USED, tried: { ...r.tried, model: USED } })),
    };
  };
  const routes: Record<string, Route> = {
    'GET /tests': () => ({ body: { tests: [summary()] } }),
    'GET /tests/t1': () => ({ body: detail() }),
  };

  it('is listed with the name of the version, against today’s', async () => {
    open(routes);
    const table = await screen.findByRole('table', { name: 'Pruebas' });
    expect(within(table).getAllByRole('columnheader')[0].textContent).toBe('Qué se probó');
    expect(within(table).getAllByRole('row')[1].textContent).toContain('Moneda en pesosContra las de hoy');
  });

  it('says what changed with the copies of the test, and says «las de hoy» in the result', async () => {
    at('&vista=pruebas&prueba=t1');
    const { sent } = open(routes);
    const changed = await screen.findByRole('region', { name: 'Qué cambió' });
    expect(changed.textContent).toContain('Los sellos no cuentan.');
    expect(sent.some((s) => s.url.startsWith('/instructions'))).toBe(false);
    const panel = screen.getByRole('region', { name: 'Conviene' });
    expect(panel.textContent).toContain('Lee bien bastantes más facturas que las de hoy.');
    expect(panel.textContent).toContain('A pruebaMoneda en pesos');
    await waitFor(() => expect(panel.textContent).toContain('ModeloGemini Lite'));
    const sides = screen.getByRole('table', { name: 'Las dos' });
    expect(within(sides).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Medida',
      'Las de hoy',
      'A prueba',
    ]);
    const failures = screen.getByRole('table', { name: 'Datos que fallan' });
    expect(within(failures).getAllByRole('columnheader')[1].textContent).toBe('Las de hoy');
    const invoices = screen.getByRole('table', { name: 'Facturas con fallas' });
    expect(headersOf(invoices)).toEqual(['Factura', 'Qué pasó', 'Las de hoy', 'A prueba']);
    expect(versionsOf(invoices, /Corralón/)).toEqual([
      ['3 de 3', []],
      ['1 de 3Total · CAE', ['Total · CAE']],
    ]);
    expect(versionsOf(invoices, /Ferretería/)[0]).toEqual(['0 de 3Renglones', ['Renglones']]);
    expect(document.body.textContent).not.toMatch(/[Ee]l de hoy|modelo probado/);
  });

  it.each([
    ['serious-failure', 'En algunas facturas, esta versión se equivoca en datos graves más que las de hoy.'],
    ['loses-more', 'Esta versión falla en bastantes más facturas de las que mejora.'],
    ['cheaper', 'Sale más barata o tarda menos'],
    ['serious-to-review', 'En algunas facturas, esta versión tuvo errores graves más veces que las de hoy'],
    ['not-proven', 'no se pudo comprobar que una sea mejor que la otra. No quiere decir que sean iguales.'],
  ])('gives the reason «%s» about the version, not about a model', async (reason, sentence) => {
    at('&vista=pruebas&prueba=t1');
    open({ ...routes, 'GET /tests/t1': () => ({ body: detail({ summary: summary({ reason: reason as never }) }) }) });
    await screen.findByRole('region', { name: 'Qué cambió' });
    expect(document.body.textContent).toContain(sentence);
  });

  it('shows the progress against today’s', async () => {
    at('&vista=pruebas&prueba=t1');
    const going = running({ instructions, triedModel: USED, models: [{ model: USED }] as never });
    open({ 'GET /tests/t1': () => ({ body: detail({ summary: going, results: [], cases: [] }) }) });
    expect(await screen.findByRole('heading', { name: 'Moneda en pesos contra las de hoy' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Qué cambió' })).toBeTruthy();
  });

  it('names the two sides of an invoice after the instructions', async () => {
    at('&vista=pruebas&prueba=t1&caso=c1');
    open({
      ...routes,
      'GET /tests/t1/cases/c1': () => ({
        body: { ...invoice, trials: invoice.trials.map((t) => ({ ...t, model: USED })) },
      }),
    });
    const table = await screen.findByRole('table', { name: 'Las tres lecturas' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Dato',
      'Tenía que decir',
      'Las de hoy',
      'A prueba',
    ]);
    expect(document.body.textContent).toContain('A prueba, lectura 3: El modelo no contestó.');
    expect(document.body.textContent).not.toMatch(/[Ee]l de hoy/);
  });

  it('is named by its version among the ones to take the failed invoices from', async () => {
    open(routes);
    const modal = await newTest();
    fireEvent.change(modal.getByLabelText('Facturas'), { target: { value: 'failed' } });
    expect(modal.getByRole('option', { name: /20\/12\/2026 · Moneda en pesos/ })).toBeTruthy();
  });
});
