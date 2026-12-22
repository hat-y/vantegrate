// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosAppModelsDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { ARCONTE_SETUP_SECTION } from '@/core/setup/arconteSection';
import { VANTIOS_APP_MODELS_ITEM } from '@/core/setup/vantiosSection';
import { VantiosAppModelsPage } from '../VantiosAppModelsPage';
import { MODELS, json } from './fixtures';

const INHERITED: VantiosAppModelsDto = {
  app: 'arconte',
  custom: false,
  standardModel: 'openai/gpt-6-luna',
  lightModel: 'google/gemini-2.5-flash-lite',
  tenantStandardModel: 'openai/gpt-6-luna',
  tenantLightModel: 'google/gemini-2.5-flash-lite',
};
const OWN: VantiosAppModelsDto = {
  ...INHERITED,
  custom: true,
  standardModel: 'google/gemini-2.5-pro',
  lightModel: 'vendor/free-model',
};

type Call = { method: string; url: string; body?: unknown };
let state: VantiosAppModelsDto;
let calls: Call[];
let getReply: () => Response;
let putReply: (body: Record<string, string>) => Response;

beforeEach(() => {
  state = INHERITED;
  calls = [];
  getReply = () => json(state);
  putReply = (body) => json({ ...OWN, standardModel: body.standardModel, lightModel: body.lightModel });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/setup/vantios/models') return json(MODELS);
      if (url === '/api/setup/vantios/apps/arconte/models') {
        if (method === 'PUT') return putReply(JSON.parse(String(init?.body)));
        if (method === 'DELETE') return json(INHERITED);
        return getReply();
      }
      return json({ message: 'no existe' }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosAppModelsPage app="arconte" section={ARCONTE_SETUP_SECTION} item={VANTIOS_APP_MODELS_ITEM} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Modelo de IA' });
}

const picker = (name: string) => screen.getByRole('group', { name });
const writes = () => calls.filter((c) => c.method !== 'GET' && c.url.includes('/apps/'));

describe('Setup > Arconte > Modelo de IA', () => {
  it('without a choice of its own says the app uses the one of Consumo y topes, by name, and offers to choose', async () => {
    await renderPage();
    const line = await screen.findByTestId('app-models-inherited');
    await waitFor(() => expect(line.textContent).toContain('OpenAI: GPT-6 Luna'));
    expect(line.textContent).toContain('Usa el de VantiOS (Consumo y topes)');
    expect(line.textContent).toContain('Gemini 2.5 Flash Lite');
    expect(screen.queryByRole('group', { name: 'Modelo principal' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Elegir un modelo para Arconte' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Volver al de Consumo y topes' })).toBeNull();
  });

  it('with its own models shows the pickers with them and the way back, and no message about inheriting', async () => {
    state = OWN;
    await renderPage();
    await screen.findByRole('searchbox', { name: 'Modelo principal' });
    expect(within(picker('Modelo principal')).getByTestId(/-chosen$/).textContent).toContain('Gemini 2.5 Pro');
    expect(within(picker('Modelo de ahorro')).getByTestId(/-chosen$/).textContent).toContain('Vendor: Free');
    expect(screen.queryByTestId('app-models-inherited')).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver al de Consumo y topes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Guardar modelo' }).hasAttribute('disabled')).toBe(true);
  });

  it('choosing starts from the models of Consumo y topes; nothing is sent until the save is confirmed, then only the two models go', async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Elegir un modelo para Arconte' }));
    await screen.findByRole('searchbox', { name: 'Modelo principal' });
    expect(within(picker('Modelo principal')).getByTestId(/-chosen$/).textContent).toContain('OpenAI: GPT-6 Luna');
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Gemini 2.5 Pro/ }));
    expect(screen.getByText('Cambios sin guardar')).toBeTruthy();
    expect(writes()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Guardar el modelo de Arconte' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(writes()).toHaveLength(0);
    state = OWN;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Modelo de IA de Arconte guardado');
    expect(writes()).toEqual([
      {
        method: 'PUT',
        url: '/api/setup/vantios/apps/arconte/models',
        body: { standardModel: 'google/gemini-2.5-pro', lightModel: 'google/gemini-2.5-flash-lite' },
      },
    ]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Volver al de Consumo y topes' })).toBeTruthy());
  });

  it('cancelling the confirmation or the choice sends nothing', async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Elegir un modelo para Arconte' }));
    await screen.findByRole('searchbox', { name: 'Modelo principal' });
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Gemini 2.5 Pro/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Guardar el modelo de Arconte' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByTestId('app-models-inherited')).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  it('shows the server error under the field and keeps the choice when a model is refused', async () => {
    state = OWN;
    putReply = () =>
      json(
        {
          code: 'VALIDATION_ERROR',
          errors: [{ pointer: '/lightModel', detail: 'El modelo de ahorro «x/y» no está en el catálogo de modelos. Elegí uno de la lista.' }],
        },
        400,
      );
    await renderPage();
    await screen.findByRole('searchbox', { name: 'Modelo principal' });
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Vendor: Free/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelo' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Guardar' }));
    const error = await screen.findByText(/«x\/y» no está en el catálogo de modelos/);
    expect(screen.getByRole('searchbox', { name: 'Modelo de ahorro' }).getAttribute('aria-describedby')).toContain(error.id);
    expect(screen.getByText('Cambios sin guardar')).toBeTruthy();
  });

  it('going back to Consumo y topes asks first, then deletes the choice and shows the inherited state', async () => {
    state = OWN;
    await renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Volver al de Consumo y topes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Volver al modelo de Consumo y topes' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(writes()).toHaveLength(0);
    state = INHERITED;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    await screen.findByText('Arconte vuelve a usar el modelo de Consumo y topes');
    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/setup/vantios/apps/arconte/models', body: undefined }]);
    await screen.findByTestId('app-models-inherited');
  });

  it('draws no section when the account lacks the grant (403), and an error with a retry on other failures', async () => {
    getReply = () => json({ code: 'FORBIDDEN', detail: 'missing capability tool.vantios-models:execute' }, 403);
    await renderPage();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/apps/arconte/models'))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Modelo de IA' })).toBeNull());
    expect(screen.queryByRole('button', { name: /Elegir un modelo/ })).toBeNull();
    cleanup();

    getReply = () => json({ message: 'boom' }, 500);
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosAppModelsPage app="arconte" section={ARCONTE_SETUP_SECTION} item={VANTIOS_APP_MODELS_ITEM} />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('Ocurrió un error en el servidor. Intentá de nuevo.');
    getReply = () => json(state);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByTestId('app-models-inherited');
  });
});
