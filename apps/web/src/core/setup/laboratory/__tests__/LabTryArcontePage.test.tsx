// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LabReadingDto } from '@vantegrate/api-types';
import { LabTryArcontePage } from '../LabTryArcontePage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const USED = 'google/gemini-3.1-flash-lite';
const OTHER = 'openai/gpt-6-sol';
const price = { inputMicroUsdPerMtok: 1, outputMicroUsdPerMtok: 1, inputPriceDisplay: 'US$ 0,10', outputPriceDisplay: 'US$ 0,40' };
const CATALOG = {
  source: 'openrouter',
  fetchedAt: '2026-12-26T00:00:00Z',
  models: [
    { id: OTHER, name: 'GPT-6 Sol', ...price },
    { id: USED, name: 'Gemini 3.1 Flash Lite', ...price },
  ],
};

function reading(over: Partial<LabReadingDto>, values: Record<string, string>): LabReadingDto {
  return {
    model: USED,
    inUse: true,
    provider: 'Google',
    fields: Object.entries(values).map(([field, value]) => ({ field, value })),
    lines: [{ lineNumber: 1, description: 'Cemento', quantity: '20.0000', amount: '1000.00' }],
    costMicroUsd: 1000,
    latencyMs: 4600,
    ...over,
  };
}
const SAME = { documentType: 'NotaCredito', supplierName: 'Corralón Norte', issueDate: '2026-06-18', currency: 'ARS' };
const BOTH = [
  reading({}, { ...SAME, totalAmount: '143300.00', cae: '70123' }),
  reading({ model: OTHER, inUse: false, provider: undefined, costMicroUsd: undefined }, { ...SAME, totalAmount: '148300.00' }),
];

type Reply = { status?: number; body: unknown } | Promise<never>;
function open(read: () => Reply = () => ({ body: { results: BOTH } }), models: { status?: number; body: unknown } = { body: CATALOG }) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      const reply = await read();
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }
    const reply = url.endsWith('/api/auth/me')
      ? { body: { user: { permissions: ['tool.agent-lab:execute', 'tool.agent-lab-run:execute', 'tool.agent-lab-settings:execute'] } } }
      : url.endsWith('/agents')
        ? { body: [{ key: 'arconte-reading', models: [{ model: USED }] }] }
        : models;
    return new Response(JSON.stringify(reply.body), { status: ('status' in reply ? reply.status : undefined) ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LabTryArcontePage />
    </QueryClientProvider>,
  );
  return sent;
}

const file = (name = 'factura.pdf', type = 'application/pdf', size = 5) => {
  const f = new File(['%PDF-'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
const choose = async (f: File) => fireEvent.change(await screen.findByLabelText('Elegir documento'), { target: { files: [f] } });
const model = () => screen.findByRole<HTMLInputElement>('combobox', { name: 'Modelo' });
const pick = async (id: string) => {
  fireEvent.click(await model());
  const { name } = CATALOG.models.find((m) => m.id === id)!;
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${name}`) }));
};
const go = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(Leer|Leyendo…)$/ });

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:doc', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Probar la lectura de facturas', () => {
  it('starts with the model in use and asks for a document first', async () => {
    const sent = open();
    const box = await model();
    await waitFor(() => expect(box.value).toBe('Gemini 3.1 Flash Lite, el de hoy'));
    expect(go().disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('reads with both and marks what they read differently', async () => {
    const sent = open();
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    const table = await screen.findByRole('table', { name: 'Lo que leyó cada modelo' });
    expect(sent).toEqual([{ base64: btoa('%PDF-'), model: OTHER, compare: true }]);
    expect(screen.getByRole('status').textContent).toBe('Listo: el resultado está abajo.');
    const row = (name: string) => within(table).getByRole('row', { name: new RegExp(`^${name}`) }).textContent;
    expect(row('Total')).toBe('TotalDistinto$ 143.300,00$ 148.300,00');
    expect(row('CAE')).toBe('CAEDistinto70123No lo leyó');
    expect(row('Tipo de documento')).toBe('Tipo de documentoNota de créditoNota de crédito');
    expect(row('Fecha de emisión')).toBe('Fecha de emisión18/06/202618/06/2026');
    expect(within(table).queryByRole('row', { name: /^Vencimiento/ })).toBeNull();
    // What differs is not to be looked for: it comes first.
    const names = within(table).getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    expect(names.map((n) => n.includes('Distinto'))).toEqual(names.map((_, i) => i < 2));
    expect(screen.getByText('2 datos distintos')).toBeTruthy();
    // What each one took; a cost nobody reported is not free.
    expect(screen.getByText('4,6 s · US$ 0,0010 · Google')).toBeTruthy();
    expect(screen.getByText('4,6 s · Sin costo informado')).toBeTruthy();
    expect(screen.getAllByText(/Cemento/)).toHaveLength(2);
  });

  it('readings that only differ in a line are not the same', async () => {
    const lines = [{ lineNumber: 1, description: 'Cemento', quantity: '2.0000', amount: '1000.00' }];
    open(() => ({ body: { results: [BOTH[0], { ...BOTH[0], model: OTHER, inUse: false, lines }] } }));
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    expect(await screen.findByText('1 dato distinto')).toBeTruthy();
    expect(screen.getByRole('row', { name: /^Renglones/ }).textContent).toBe('RenglonesDistinto11');
  });

  it('shows of each line everything that can make it different', async () => {
    const line = { lineNumber: 1, code: 'C-1', description: 'Cemento', quantity: '20.0000', unit: 'u', unitPrice: '50.0000', amount: '1000.00' };
    const one = (vatRate: string) => ({ ...BOTH[0], lines: [{ ...line, vatRate }] });
    open(() => ({ body: { results: [one('21.00'), { ...one('10.50'), model: OTHER, inUse: false }] } }));
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    expect(await screen.findByText('C-1 · u · $ 50,00 cada uno · IVA 21 %')).toBeTruthy();
    expect(screen.getByText('C-1 · u · $ 50,00 cada uno · IVA 10,5 %')).toBeTruthy();
  });

  it('a cost is rounded to four decimals', async () => {
    open(() => ({ body: { results: [{ ...BOTH[0], costMicroUsd: 8250 }] } }));
    await choose(file());
    fireEvent.click(go());
    expect(await screen.findByText('4,6 s · US$ 0,0083 · Google')).toBeTruthy();
  });

  it('two equal readings are not called right', async () => {
    open(() => ({ body: { results: [BOTH[0], { ...BOTH[0], model: OTHER, inUse: false }] } }));
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    expect(await screen.findByText('Los dos leyeron lo mismo')).toBeTruthy();
    expect(screen.queryByText('Distinto')).toBeNull();
  });

  it('a CUIT that cannot be is said, above all when both read the same', async () => {
    const wrong = { ...SAME, supplierTaxId: '30-71234567-1', buyerTaxId: '30-36151743-1' };
    open(() => ({ body: { results: [reading({}, wrong), reading({ model: OTHER, inUse: false }, wrong)] } }));
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    expect(await screen.findByText('Los dos leyeron lo mismo · 1 dato para revisar')).toBeTruthy();
    const [, first, second] = screen.getAllByRole('row');
    expect(within(first).getAllByText('CUIT inválido: revisá los dígitos en la factura.')).toHaveLength(2);
    expect(within(first).getByRole('rowheader').textContent).toBe('CUIT del cliente');
    expect(within(second).queryByText(/CUIT inválido/)).toBeNull();
  });

  it('the identification of a foreign supplier is no CUIT', async () => {
    const foreign = { ...SAME, supplierForeign: 'true', supplierTaxId: '99-4690650' };
    open(() => ({ body: { results: [reading({}, foreign)] } }));
    await choose(file());
    fireEvent.click(go());
    expect(await screen.findByText('99-4690650')).toBeTruthy();
    expect(screen.queryByText(/CUIT inválido/)).toBeNull();
  });

  it('with the model in use, or without comparing, only one is asked', async () => {
    const sent = open(() => ({ body: { results: [BOTH[0]] } }));
    await choose(file());
    expect((await screen.findByRole<HTMLInputElement>('switch', { name: 'Comparar con el de hoy' })).disabled).toBe(true);
    fireEvent.click(go());
    await screen.findByRole('table', { name: 'Lo que leyó cada modelo' });
    await pick(OTHER);
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Comparar con el de hoy' }));
    fireEvent.click(go());
    await waitFor(() => expect(sent.map((s) => [s.model, s.compare])).toEqual([[USED, false], [OTHER, false]]));
  });

  it('a model that fails says why next to the one that read', async () => {
    const failed = { model: OTHER, inUse: false, fields: [], lines: [], error: 'El modelo tardó demasiado.' };
    open(() => ({ body: { results: [BOTH[0], failed] } }));
    await choose(file());
    await pick(OTHER);
    fireEvent.click(go());
    expect(await screen.findByText('El modelo tardó demasiado.')).toBeTruthy();
    expect(screen.getByText('$ 143.300,00')).toBeTruthy();
    expect(screen.queryByText('Distinto')).toBeNull();
    expect(screen.queryByText(/datos? distintos?/)).toBeNull();
  });

  it.each([
    [file('hoja.xlsx', 'application/vnd.ms-excel'), 'Subí un PDF o una imagen JPG, PNG o WebP.'],
    [file('grande.pdf', 'application/pdf', 4 * 1024 * 1024 + 1), 'El archivo pesa más de 4 MB. Subilo con menor resolución.'],
    [file('vacio.pdf', 'application/pdf', 0), 'El archivo está vacío.'],
  ])('refuses a file it cannot read', async (bad, message) => {
    open();
    await choose(bad);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(go().disabled).toBe(true);
  });

  it('at the cap it says so and links to Ajustes', async () => {
    open(() => ({ status: 429, body: { code: 'LAB_CAP_REACHED', detail: 'Se llegó al tope mensual de pruebas del Laboratorio.' } }));
    await choose(file());
    fireEvent.click(go());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Se llegó al tope mensual de pruebas/);
    expect(within(alert).getByRole('link').getAttribute('href')).toBe('/setup/laboratorio/ajustes');
    expect(go().disabled).toBe(false);
  });

  it('while it reads nothing can change', async () => {
    open(() => new Promise<never>(() => undefined));
    await choose(file());
    fireEvent.click(go());
    await waitFor(() => expect(go().textContent).toBe('Leyendo…'));
    expect((await model()).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Elegir otro documento').disabled).toBe(true);
  });

  it('without the catalogue the model in use can still be tried', async () => {
    open(undefined, { status: 503, body: {} });
    expect(await screen.findByText('No se pudo cargar la lista de modelos.')).toBeTruthy();
    expect((await model()).value).toBe(`${USED}, el de hoy`);
  });
});
