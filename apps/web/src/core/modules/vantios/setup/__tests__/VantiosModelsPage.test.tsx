// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosModelsPage } from '../VantiosModelsPage';
import { EMPTY_USAGE, MODELS, SETTINGS, json, stubVantiosApi, type Api } from './fixtures';

let api: Api;

beforeEach(() => {
  api = stubVantiosApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosModelsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('tab', { name: /Estándar/ });
  await screen.findByRole('article', { name: 'OpenAI: GPT-6 Luna' });
}

const bar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });
const card = (name: string) => screen.getByRole('article', { name });

// Numbers of the fixture: December 2026, US$ 41,20 spent up to Sunday the 13th, projected to
// US$ 103,18 at the pace of the last two weeks (weekdays and weekends apart). The Estándar level
// answered with GPT-6 Luna: 168 M tokens in and 14,6 M out, US$ 24,10 so far.
describe('Setup > VantiOS > Modelos', () => {
  it('lists the three levels, each with its model and price, and compares the models of the catalogue side by side', async () => {
    await renderPage();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.id)).toEqual(['tab-light', 'tab-standard', 'tab-deep']);
    expect(screen.getByRole('tab', { name: /Ligero[\s\S]*Gemini 2\.5 Flash Lite/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Profundo[\s\S]*Gemini 2\.5 Pro[\s\S]*Entrada US\$ 1,25 · Salida US\$ 10,00 por 1 M/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Estándar/ }).getAttribute('aria-selected')).toBe('true');

    const luna = card('OpenAI: GPT-6 Luna');
    expect(within(luna).getByText('Modelo actual')).toBeTruthy();
    expect(within(luna).getByText('openai/gpt-6-luna')).toBeTruthy();
    expect(within(luna).getByText('US$ 0,10')).toBeTruthy();
    expect(within(luna).getByText('US$ 0,50')).toBeTruthy();
    expect(within(luna).getByText('400 mil tokens')).toBeTruthy();
    expect(within(luna).getByText('Herramientas')).toBeTruthy();
    expect(within(luna).getByRole('button', { name: 'En uso para Estándar' })).toHaveProperty('disabled', true);
    // The catalogue offers no speed figure: none is invented.
    expect(screen.queryByText(/Velocidad/)).toBeNull();
    // Closest in price to Luna: Flash Lite and the free model.
    expect(screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual([
      'OpenAI: GPT-6 Luna',
      'Google: Gemini 2.5 Flash Lite',
      'Vendor: Free',
    ]);
    expect(within(card('Google: Gemini 2.5 Flash Lite')).getByText('1 M tokens')).toBeTruthy();
    expect(within(card('Vendor: Free')).getByText('No informado')).toBeTruthy();
    expect(screen.getByText('Catálogo de OpenRouter en vivo')).toBeTruthy();
  });

  it('estimates the month of each candidate from this month\'s real usage', async () => {
    await renderPage();
    const luna = card('OpenAI: GPT-6 Luna');
    expect(within(luna).getByText('US$ 60,35')).toBeTruthy();
    expect(within(luna).getByText('Es lo que gastás hoy con este nivel.')).toBeTruthy();
    const lite = card('Google: Gemini 2.5 Flash Lite');
    expect(within(lite).getByText('US$ 56,70')).toBeTruthy();
    expect(within(lite).getByText('−US$ 3,66 por mes')).toBeTruthy();
    const free = card('Vendor: Free');
    expect(within(free).getByText('Costo mensual estimado').parentElement?.textContent).toContain('US$ 0,00 / mes');
    expect(within(free).getByText('−US$ 60,35 por mes')).toBeTruthy();
  });

  it('warns when a pricier model would push the projected month past the budget', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Comparar con otro modelo del catálogo'), {
      target: { value: 'google/gemini-2.5-pro' },
    });
    const pro = card('Google: Gemini 2.5 Pro');
    expect(within(pro).getByText('US$ 891,54')).toBeTruthy();
    expect(within(pro).getByText('+US$ 831,18 por mes')).toBeTruthy();
    expect(within(pro).getByText('Con este modelo el mes superaría el presupuesto.')).toBeTruthy();
  });

  it('says there is nothing to estimate in a month without usage', async () => {
    api.usage = EMPTY_USAGE;
    await renderPage();
    expect(screen.getAllByText('Todavía no hay consumo este mes para estimarlo.')).toHaveLength(3);
    expect(screen.queryByText(/por mes$/)).toBeNull();
  });

  it('"Usar para" only marks an unsaved change; Guardar sends it and the rest stays as it was', async () => {
    api.settings = { ...SETTINGS, userMonthlyCapCents: 2500 };
    await renderPage();
    expect(bar()).toBeNull();
    fireEvent.click(within(card('Google: Gemini 2.5 Flash Lite')).getByRole('button', { name: 'Usar para Estándar' }));

    expect(within(card('Google: Gemini 2.5 Flash Lite')).getByText('Elegido, sin guardar')).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /Estándar/ })).getByText('Cambio sin guardar')).toBeTruthy();
    expect(bar()).not.toBeNull();
    expect(api.puts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(api.puts).toHaveLength(1);
    expect(api.puts[0]).toEqual({ ...SETTINGS, standardModel: 'google/gemini-2.5-flash-lite', userMonthlyCapCents: 2500 });
    // After saving, the picked model is the current one.
    expect(within(card('Google: Gemini 2.5 Flash Lite')).getByText('Modelo actual')).toBeTruthy();
    expect(bar()).toBeNull();
  });

  it('"Deshacer elección" and Descartar go back to the saved model without saving anything', async () => {
    await renderPage();
    fireEvent.click(within(card('Vendor: Free')).getByRole('button', { name: 'Usar para Estándar' }));
    fireEvent.click(within(card('Vendor: Free')).getByRole('button', { name: 'Deshacer elección' }));
    expect(bar()).toBeNull();

    fireEvent.click(within(card('Vendor: Free')).getByRole('button', { name: 'Usar para Estándar' }));
    fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: 'Descartar' }));
    expect(bar()).toBeNull();
    expect(within(card('OpenAI: GPT-6 Luna')).getByText('Modelo actual')).toBeTruthy();
    expect(api.puts).toHaveLength(0);
  });

  it('each level keeps its own choice while you move between tabs, with the arrow keys too', async () => {
    await renderPage();
    fireEvent.click(within(card('Vendor: Free')).getByRole('button', { name: 'Usar para Estándar' }));
    const deep = screen.getByRole('tab', { name: /Profundo/ });
    fireEvent.keyDown(screen.getByRole('tab', { name: /Estándar/ }), { key: 'ArrowDown' });
    expect(deep.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { level: 2, name: 'Profundo' })).toBeTruthy();
    expect(within(card('Google: Gemini 2.5 Pro')).getByText('Modelo actual')).toBeTruthy();
    expect(within(screen.getByRole('tab', { name: /Estándar/ })).getByText('Cambio sin guardar')).toBeTruthy();
  });

  it('says so when the catalogue is the built-in copy, and retries it', async () => {
    api.modelsReply = () => json({ ...MODELS, source: 'fallback' });
    await renderPage();
    expect(screen.getByText('Copia local del catálogo')).toBeTruthy();
    expect(screen.getByText(/lista básica con precios de referencia/)).toBeTruthy();
    const before = api.urls.filter((u) => u.endsWith('/models')).length;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar el catálogo' }));
    await waitFor(() => expect(api.urls.filter((u) => u.endsWith('/models')).length).toBe(before + 1));
  });

  it('shows a model that left the catalogue as the current one, not listed', async () => {
    api.settings = { ...SETTINGS, standardModel: 'vendor/retirado' };
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosModelsPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    const retired = await screen.findByRole('article', { name: 'vendor/retirado' });
    expect(within(retired).getByText('Este modelo no está en el catálogo actual.')).toBeTruthy();
    expect(within(retired).getByText('Modelo actual')).toBeTruthy();
  });

  it('falls back to typing the id when the catalogue cannot be loaded; the server error shows under the field', async () => {
    api.modelsReply = () => json({ message: 'boom' }, 500);
    api.putReply = () =>
      json(
        {
          code: 'VALIDATION_ERROR',
          errors: [
            {
              pointer: '/standardModel',
              detail: 'El modelo estándar «x/y» no está en el catálogo de OpenRouter. Elegí uno de la lista.',
            },
          ],
        },
        400,
      );
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosModelsPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    const input = (await screen.findByLabelText('Modelo estándar')) as HTMLInputElement;
    expect(input.type).toBe('text');
    expect(screen.getByText(/No se pudo cargar el catálogo de modelos/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'x/y' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    const error = await screen.findByText(/«x\/y» no está en el catálogo de OpenRouter/);
    expect(input.getAttribute('aria-describedby')).toContain(error.id);
    expect(bar()).not.toBeNull();
  });

  it('shows a notice instead of the page without setup:manage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'forbidden', code: 'FORBIDDEN' }, 403)));
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosModelsPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso para configurar VantiOS');
    expect(screen.queryByRole('tab')).toBeNull();
  });
});
