// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { SETTINGS_KEY } from '../adminClient';
import { VantiosGeneralModelPage } from '../VantiosGeneralModelPage';
import { MODELS_SETTINGS, SETTINGS, json, stubVantiosApi, type Api } from './fixtures';

let api: Api;

beforeEach(() => {
  api = stubVantiosApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosGeneralModelPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}

const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
const saveButton = () => screen.queryByRole('button', { name: 'Guardar cambios' });
const loaded = () => screen.findByRole('combobox', { name: 'Para responder' });

describe('Setup > VantiOS > Modelo de IA general', () => {
  it('shows both saved models as dropdowns with name and price, without the technical name', async () => {
    renderPage();
    await loaded();
    expect(screen.getByRole('heading', { level: 1, name: 'Modelo de IA general' })).toBeTruthy();
    expect(select('Para responder').value).toBe(MODELS_SETTINGS.standardModel);
    expect(select('Al llegar al tope').value).toBe(MODELS_SETTINGS.lightModel);
    expect(select('Para responder').selectedOptions[0].textContent).toBe('OpenAI: GPT-6 Luna · US$ 0,10 / 0,50 por millón');
    expect(document.body.textContent).not.toContain('openai/gpt-6-luna');
    expect(screen.getByText(/Solo se usa cuando se llega al presupuesto/).textContent).toContain(
      'Seguir con un modelo más económico',
    );
    expect(saveButton()).toBeNull();
  });

  it('choosing only marks it; saving sends the two models to their own endpoint and keeps the cached settings in step', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(SETTINGS_KEY, SETTINGS);
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <VantiosGeneralModelPage />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await loaded();
    fireEvent.change(select('Para responder'), { target: { value: 'vendor/free-model' } });
    expect(api.modelsPuts).toHaveLength(0);
    fireEvent.click(saveButton() as HTMLElement);
    await screen.findByText('Modelos de VantiOS guardados');
    expect(api.modelsPuts).toEqual([{ standardModel: 'vendor/free-model', lightModel: MODELS_SETTINGS.lightModel }]);
    expect(api.puts).toHaveLength(0);
    expect(client.getQueryData(SETTINGS_KEY)).toEqual({ ...SETTINGS, standardModel: 'vendor/free-model' });
    expect(saveButton()).toBeNull();
  });

  it('Descartar goes back to the saved models without saving', async () => {
    renderPage();
    await loaded();
    fireEvent.change(select('Para responder'), { target: { value: 'vendor/free-model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(select('Para responder').value).toBe(MODELS_SETTINGS.standardModel);
    expect(saveButton()).toBeNull();
    expect(api.modelsPuts).toHaveLength(0);
  });

  it('shows the server error under the field and keeps the choice', async () => {
    api.modelsPutReply = () =>
      json({ code: 'VALIDATION_ERROR', errors: [{ pointer: '/standardModel', detail: 'El modelo «x/y» no está en el catálogo.' }] }, 400);
    renderPage();
    await loaded();
    fireEvent.change(select('Para responder'), { target: { value: 'vendor/free-model' } });
    fireEvent.click(saveButton() as HTMLElement);
    const error = await screen.findByText('El modelo «x/y» no está en el catálogo.');
    expect(select('Para responder').getAttribute('aria-describedby')).toContain(error.id);
    expect(select('Para responder').value).toBe('vendor/free-model');
    expect(saveButton()).not.toBeNull();
  });

  it('keeps a saved model that left the catalogue selected, and says so', async () => {
    api.modelsSettingsReply = () => json({ ...MODELS_SETTINGS, standardModel: 'gone/model' });
    renderPage();
    await loaded();
    expect(select('Para responder').value).toBe('gone/model');
    expect(screen.getByText('El modelo guardado ya no está disponible. Elegí otro.')).toBeTruthy();
    expect(saveButton()).toBeNull();
  });

  it('falls back to typing the id when the catalogue cannot be loaded', async () => {
    api.modelsReply = () => json({ message: 'boom' }, 500);
    renderPage();
    const input = (await screen.findByRole('textbox', { name: 'Para responder' })) as HTMLInputElement;
    expect(input.value).toBe(MODELS_SETTINGS.standardModel);
    expect(screen.getAllByText(/No se pudo cargar el catálogo de modelos/)).toHaveLength(2);
  });

  it("compares this month's cost with another model, closed by default and without changing anything", async () => {
    renderPage();
    await loaded();
    expect(screen.queryByLabelText('Modelo a comparar')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Comparar el costo con otro modelo' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    await screen.findByRole('list', { name: 'Gasto por modelo' });
    fireEvent.change(screen.getByLabelText('Modelo a comparar'), { target: { value: 'google/gemini-2.5-pro' } });
    const text = document.getElementById('modelos-comparar')?.textContent ?? '';
    expect(text).toContain('Gemini 2.5 Pro');
    expect(text).toContain('US$ 891,54');
    expect(text).toContain('+US$ 831,18 por mes');
    expect(text).toContain('superaría el presupuesto');
    expect(saveButton()).toBeNull();
  });

  it('says which licensed apps use the general one and which have their own, with the way to each', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Apps y su modelo' });
    await within(list).findByText('Usa uno propio');
    const links = within(list).getAllByRole('link');
    expect(links.map((l) => [l.textContent?.includes('Sellium'), l.getAttribute('href')])).toEqual([
      [true, '/setup/sellium/modelo-ia'],
      [false, '/setup/arconte/modelo-ia'],
    ]);
    expect(links[0].textContent).toContain('Usa el general');
  });

  it('lists only the licensed apps, and offers a retry instead of guessing when one cannot be read', async () => {
    api.modules = ['vantios', 'arconte'];
    let fail = true;
    api.appModelsReply = (app) =>
      fail
        ? json({ message: 'boom' }, 500)
        : json({ app, custom: false, ...MODELS_SETTINGS, tenantStandardModel: 'a', tenantLightModel: 'b' });
    renderPage();
    await screen.findByText('No pudimos saber qué usa cada app.');
    expect(screen.queryByText('Usa el general')).toBeNull();
    expect(api.urls).not.toContain('/api/setup/vantios/apps/sellium/models');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText('Usa el general');
  });

  it('splits this month by model, with the way to Consumo y topes', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    await within(list).findByText('OpenAI: GPT-6 Luna');
    expect(within(list).getAllByRole('listitem')[0].textContent).toContain('principal');
    expect(screen.getByRole('link', { name: 'Ver consumo' }).getAttribute('href')).toBe(
      '/setup/administracion/vantios-consumo',
    );
    await waitFor(() => expect(screen.getByText('En diciembre, US$ 41,20 en total.')).toBeTruthy());
  });

  it('says so, without the form, when the account lacks the grant (403)', async () => {
    api.modelsSettingsReply = () => json({ code: 'FORBIDDEN' }, 403);
    renderPage();
    await screen.findByText('No tenés permiso para cambiar el modelo de IA.');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });
});
