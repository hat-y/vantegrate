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
import { MODELS, aiApp, json } from './fixtures';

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
let usageReply: () => Response;

beforeEach(() => {
  state = INHERITED;
  calls = [];
  getReply = () => json(state);
  usageReply = () => json(aiApp('arconte'));
  putReply = (body) => json({ ...OWN, standardModel: body.standardModel, lightModel: body.lightModel });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === '/api/setup/vantios/models') return json(MODELS);
      if (url === '/api/setup/ai-usage?app=arconte') return usageReply();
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
  await screen.findByRole('heading', { level: 1, name: 'Modelo de IA de Arconte' });
}

const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
const chosen = (name: string) => select(name).selectedOptions[0].textContent;
const choose = (name: string, value: string) => fireEvent.change(select(name), { target: { value } });
const general = () => screen.getByRole('radio', { name: /El general/ }) as HTMLInputElement;
const own = () => screen.getByRole('radio', { name: /Uno propio para Arconte/ }) as HTMLInputElement;
const save = () => screen.queryByRole('button', { name: 'Guardar cambios' });
const writes = () => calls.filter((c) => c.method !== 'GET' && c.url.includes('/apps/'));

describe('Setup > Arconte > Modelo de IA', () => {
  it('without a choice of its own marks the general one and says its models by name', async () => {
    await renderPage();
    const line = await screen.findByTestId('app-models-inherited');
    await waitFor(() => expect(line.textContent).toBe('OpenAI: GPT-6 Luna, y Google: Gemini 2.5 Flash Lite al llegar al tope'));
    expect(general().checked).toBe(true);
    expect(own().checked).toBe(false);
    expect(screen.queryByRole('group', { name: 'Para responder' })).toBeNull();
    expect(save()).toBeNull();
  });

  it('with its own models marks its own one and shows the pickers with them', async () => {
    state = OWN;
    await renderPage();
    await screen.findByRole('combobox', { name: 'Para responder' });
    expect(own().checked).toBe(true);
    expect(chosen('Para responder')).toContain('Gemini 2.5 Pro');
    expect(chosen('Al llegar al tope')).toContain('Vendor: Free');
    expect(save()).toBeNull();
  });

  it('choosing starts from the general models; nothing is sent until the save is confirmed, then only the two models go', async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole('radio', { name: /Uno propio para Arconte/ }));
    await screen.findByRole('combobox', { name: 'Para responder' });
    expect(chosen('Para responder')).toContain('OpenAI: GPT-6 Luna');
    choose('Para responder', 'google/gemini-2.5-pro');
    expect(screen.getByRole('region', { name: 'Cambios sin guardar' })).toBeTruthy();
    expect(writes()).toHaveLength(0);

    fireEvent.click(save() as HTMLElement);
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
    await waitFor(() => expect(own().checked).toBe(true));
    expect(save()).toBeNull();
  });

  it('cancelling the confirmation or discarding the choice sends nothing', async () => {
    await renderPage();
    fireEvent.click(await screen.findByRole('radio', { name: /Uno propio para Arconte/ }));
    await screen.findByRole('combobox', { name: 'Para responder' });
    choose('Para responder', 'google/gemini-2.5-pro');
    fireEvent.click(save() as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Guardar el modelo de Arconte' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(general().checked).toBe(true);
    expect(save()).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('shows what the app spent this month, with the way to its own page', async () => {
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto del mes de Arconte' });
    expect(list.textContent).toBe('Arconte374 usosUS$ 10,30');
    expect(screen.getByText('En diciembre, del total de US$ 41,20.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver consumo' }).getAttribute('href')).toBe('/setup/arconte/consumo');
    expect(document.querySelectorAll('[data-setup-box]')).toHaveLength(2);
  });

  it('says so when the app spent nothing this month', async () => {
    usageReply = () => json(aiApp('arconte', { costMicroUsd: 0, uses: 0 }));
    await renderPage();
    await screen.findByText('Arconte todavía no tiene consumo este mes.');
  });

  it('never shows uses without a reported cost as free', async () => {
    usageReply = () => json(aiApp('arconte', { costMicroUsd: 0, uses: 12, unknownCostUses: 12 }));
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto del mes de Arconte' });
    expect(list.textContent).toBe('Arconte12 usosSin costo informado12 usos sin costo informado');
  });

  it('leaves the spend out without permission, and offers a retry on other failures', async () => {
    usageReply = () => json({ code: 'FORBIDDEN' }, 403);
    await renderPage();
    await screen.findByTestId('app-models-inherited');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Gasto de Arconte' })).toBeNull());
    cleanup();

    usageReply = () => json({ message: 'boom' }, 500);
    await renderPage();
    await screen.findByText('No se pudo cargar el gasto de Arconte.');
    usageReply = () => json(aiApp('arconte'));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByRole('list', { name: 'Gasto del mes de Arconte' });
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
    await screen.findByRole('combobox', { name: 'Para responder' });
    choose('Para responder', 'vendor/free-model');
    fireEvent.click(save() as HTMLElement);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Guardar' }));
    const error = await screen.findByText(/«x\/y» no está en el catálogo de modelos/);
    expect(screen.getByRole('combobox', { name: 'Al llegar al tope' }).getAttribute('aria-describedby')).toContain(error.id);
    expect(save()).toBeTruthy();
  });

  it('going back to the general one asks first, then deletes the choice', async () => {
    state = OWN;
    await renderPage();
    fireEvent.click(await screen.findByRole('radio', { name: /El general/ }));
    fireEvent.click(save() as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Volver al modelo general' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(writes()).toHaveLength(0);
    state = INHERITED;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    await screen.findByText('Arconte vuelve a usar el modelo general');
    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/setup/vantios/apps/arconte/models', body: undefined }]);
    await waitFor(() => expect(general().checked).toBe(true));
  });

  it('draws no section when the account lacks the grant (403), and an error with a retry on other failures', async () => {
    getReply = () => json({ code: 'FORBIDDEN', detail: 'missing capability tool.vantios-models:execute' }, 403);
    await renderPage();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/apps/arconte/models'))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Modelo de IA' })).toBeNull());
    expect(screen.queryByRole('radio')).toBeNull();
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
