// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LabSettingsPageDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { LabSettingsPage } from '../LabSettingsPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/ajustes',
}));

const PAGE: LabSettingsPageDto = {
  settings: { monthlyCapCents: 4000, warnAtPercent: 80, maxTestCents: 500, marginPoints: 10 },
  credentials: [{ provider: 'openrouter-lab', label: 'OpenRouter pruebas' }],
  costMicroUsd: 14_000_000,
  unknownCostUses: 0,
};
const SAME_KEY = 'La misma que usa la empresa';

type Reply = { status?: number; body: unknown };
function open(page: unknown, onPut: (body: unknown) => Reply = (body) => ({ body }), statuses: number[] = []) {
  const puts: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/auth/me') {
      const permissions = ['tool.agent-lab:execute', 'tool.agent-lab-settings:execute'];
      return new Response(JSON.stringify({ user: { permissions } }));
    }
    if (init?.method !== 'PUT') return new Response(JSON.stringify(page), { status: statuses.shift() ?? 200 });
    const body = JSON.parse(String(init.body));
    puts.push(body);
    const reply = onPut(body);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <LabSettingsPage />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return puts;
}
const field = (label: string) => screen.findByLabelText<HTMLInputElement>(label);
const type = async (label: string, value: string) => fireEvent.change(await field(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Ajustes', () => {
  it('shows what the tests cost this month, the cap and what is left', async () => {
    open(PAGE);
    expect(await screen.findByRole('heading', { name: 'US$ 14,00 de US$ 40,00' })).toBeTruthy();
    expect(screen.getByText('US$ 26,00')).toBeTruthy();
    expect((await field('Tope del mes (US$)')).value).toBe('40,00');
    expect((await field('Avisar al llegar a (%)')).value).toBe('80');
    expect(screen.getByRole('option', { name: SAME_KEY, selected: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it.each([
    [31_990_000, null],
    [32_000_000, 'Cerca del tope'],
    [40_000_000, 'Se llegó al tope'],
  ])('at %i micro-USD the state is %s', async (costMicroUsd, state) => {
    open({ ...PAGE, costMicroUsd });
    await screen.findByText('Quedan');
    expect(screen.queryByText('Cerca del tope') !== null).toBe(state === 'Cerca del tope');
    expect(screen.queryByText('Se llegó al tope') !== null).toBe(state === 'Se llegó al tope');
  });

  it('a cost nobody reported is told, not shown as free', async () => {
    open({ ...PAGE, costMicroUsd: 0, unknownCostUses: 2 });
    expect(await screen.findByRole('heading', { name: 'Sin costo informado' })).toBeTruthy();
    expect(screen.getByText('2 usos sin costo informado')).toBeTruthy();
    expect(screen.queryByText('Quedan')).toBeNull();
  });

  it('saves the cap in cents, the warning and the key, and the page says so', async () => {
    const puts = open(PAGE);
    await type('Tope del mes (US$)', '1.250,5');
    await type('Avisar al llegar a (%)', '70');
    await type('Clave de OpenRouter', 'openrouter-lab');
    save();
    expect(await screen.findByText('Guardaste los ajustes del Laboratorio.')).toBeTruthy();
    expect(puts).toEqual([
      { monthlyCapCents: 125_050, warnAtPercent: 70, credential: 'openrouter-lab', maxTestCents: 500, marginPoints: 10 },
    ]);
    expect(await screen.findByRole('heading', { name: 'US$ 14,00 de US$ 1.250,50' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull());
  });

  it('sends the maximum per test in cents and the points of quality', async () => {
    const puts = open(PAGE);
    expect((await field('Máximo por prueba (US$)')).value).toBe('5,00');
    expect((await field('Calidad que se acepta arriesgar (puntos)')).value).toBe('10');
    await type('Máximo por prueba (US$)', '2,5');
    await type('Calidad que se acepta arriesgar (puntos)', '20');
    save();
    await waitFor(() => expect(puts).toEqual([
      { monthlyCapCents: 4000, warnAtPercent: 80, credential: null, maxTestCents: 250, marginPoints: 20 },
    ]));
  });

  it('going back to the key of the company is sent as null', async () => {
    const puts = open({ ...PAGE, settings: { ...PAGE.settings, credential: 'openrouter-lab' } });
    await type('Clave de OpenRouter', '');
    save();
    await waitFor(() => expect(puts).toEqual([
      { monthlyCapCents: 4000, warnAtPercent: 80, credential: null, maxTestCents: 500, marginPoints: 10 },
    ]));
  });

  it.each([
    ['Tope del mes (US$)', 'mucho', 'Ingresá un monto válido, por ejemplo 40,00.'],
    ['Tope del mes (US$)', '10.000,01', 'El tope puede ser de hasta US$ 10.000,00.'],
    ['Avisar al llegar a (%)', '0', 'Ingresá un número entero entre 1 y 100.'],
    ['Avisar al llegar a (%)', '80,5', 'Ingresá un número entero entre 1 y 100.'],
    ['Máximo por prueba (US$)', 'mucho', 'Ingresá un monto válido, por ejemplo 5,00.'],
    ['Máximo por prueba (US$)', '0,09', 'Tiene que estar entre US$ 0,10 y US$ 1.000,00.'],
    ['Máximo por prueba (US$)', '1.000,01', 'Tiene que estar entre US$ 0,10 y US$ 1.000,00.'],
    ['Calidad que se acepta arriesgar (puntos)', '0', 'Ingresá un número entero entre 1 y 20.'],
    ['Calidad que se acepta arriesgar (puntos)', '21', 'Ingresá un número entero entre 1 y 20.'],
  ])('%s refuses «%s» without asking the server', async (label, value, message) => {
    const puts = open(PAGE);
    await type(label, value);
    save();
    expect(await screen.findByText(message)).toBeTruthy();
    expect((await field(label)).getAttribute('aria-invalid')).toBe('true');
    expect(puts).toEqual([]);
  });

  it('a key that was deleted is told and must be chosen again', async () => {
    const puts = open({ ...PAGE, settings: { ...PAGE.settings, credential: 'gone' } });
    expect(await screen.findByText('La clave elegida ya no está en Credenciales externas. Elegí otra.')).toBeTruthy();
    expect((await field('Clave de OpenRouter')).value).toBe('gone');
    await type('Clave de OpenRouter', 'openrouter-lab');
    expect(screen.queryByText('La clave elegida ya no está en Credenciales externas. Elegí otra.')).toBeNull();
    save();
    await waitFor(() => expect(puts).toHaveLength(1));
  });

  it('what the server refuses is shown at its field and the changes stay', async () => {
    open(PAGE, () => ({
      status: 400,
      body: { code: 'VALIDATION_ERROR', errors: [{ pointer: '/credential', detail: 'Esa clave ya no está.' }] },
    }));
    await type('Clave de OpenRouter', 'openrouter-lab');
    save();
    expect(await screen.findByText('Esa clave ya no está.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeTruthy();
  });

  it('Descartar goes back to what is saved', async () => {
    open(PAGE);
    await type('Tope del mes (US$)', '1');
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect((await field('Tope del mes (US$)')).value).toBe('40,00');
  });

  it('a failure to load can be tried again', async () => {
    open(PAGE, undefined, [500]);
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudieron cargar los ajustes.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Quedan')).toBeTruthy();
  });
});
