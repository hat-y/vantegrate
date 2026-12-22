// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosUsagePage } from '../VantiosUsagePage';
import { VANTIOS_USER_CAP_UI_ENABLED } from '../flags';
import { EMPTY_USAGE, USAGE, MODELS_SETTINGS, SETTINGS, json, stubVantiosApi, type Api } from './fixtures';

let api: Api;

beforeEach(() => {
  api = stubVantiosApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage(canChooseModels = true) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <VantiosUsagePage canChooseModels={canChooseModels} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByLabelText('Presupuesto mensual del cliente (USD)');
}

const bar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });
const budget = () => screen.getByLabelText('Presupuesto mensual del cliente (USD)') as HTMLInputElement;
const kpi = (label: string) => screen.getByText(label).parentElement as HTMLElement;

// December 2026, today Sunday the 13th: US$ 41,20 spent of a US$ 150,00 budget. The pace of the
// 13 days (9 weekdays at 4.155.556 and 4 weekend days at 950.000 micro-USD) projects the other
// 18 days (14 weekdays, 4 weekend days) to US$ 61,98: US$ 103,18 for the month.
describe('Setup > VantiOS > Consumo y topes', () => {
  it('splits the month by app in a «Por app» card, with the rows without app as «Sin app»', async () => {
    await renderPage();
    const card = (await screen.findByRole('heading', { name: 'Por app' })).closest('section') as HTMLElement;
    const rows = within(within(card).getByRole('list', { name: 'Gasto del mes por app' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Arconte59 % · 21.000 usosUS$ 24,70',
      'Sellium37 % · 13.200 usosUS$ 15,60',
      'Sin app2 % · 1.000 usosUS$ 0,90',
    ]);
    expect(USAGE.byApp.reduce((n, a) => n + a.costMicroUsd, 0)).toBe(USAGE.monthToDateMicroUsd);
  });

  it('says so when no app used VantiOS this month', async () => {
    api.usage = EMPTY_USAGE;
    await renderPage();
    const card = (await screen.findByRole('heading', { name: 'Por app' })).closest('section') as HTMLElement;
    expect(within(card).getByText('Sin consumo por app este mes')).toBeTruthy();
    expect(within(card).queryByRole('list')).toBeNull();
  });

  it('sums up the month in one navy panel with its four figures', async () => {
    await renderPage();
    const panel = await screen.findByRole('region', { name: 'US$ 41,20 de US$ 150,00' });
    expect(panel.getAttribute('data-setup-panel')).toBe('navy');
    expect(document.querySelectorAll('[data-setup-panel="navy"]')).toHaveLength(1);
    expect(within(panel).getByText('Gastado al 13 de diciembre')).toBeTruthy();
    expect(within(panel).getByText('Dentro del presupuesto')).toBeTruthy();

    const used = kpi('Presupuesto usado');
    expect(within(used).getByText('27 %')).toBeTruthy();
    expect(within(used).getByRole('progressbar', { name: 'Consumo del mes' }).getAttribute('aria-valuenow')).toBe('27');
    expect(within(used).getByText('Pasó el 41 % del mes')).toBeTruthy();

    const projection = kpi('Proyección a fin de mes');
    expect(within(projection).getByText('US$ 103,18')).toBeTruthy();
    expect(within(projection).getByText('US$ 46,82 menos que el tope')).toBeTruthy();

    const left = kpi('Quedan');
    expect(within(left).getByText('US$ 108,80')).toBeTruthy();
    expect(within(left).getByText('Unos US$ 6,04 por día')).toBeTruthy();

    const top = kpi('Mayor parte del gasto');
    expect(within(top).getByText('52 %')).toBeTruthy();
    expect(within(top).getByText('Julián Benítez · 3 personas lo usaron')).toBeTruthy();
    expect(screen.getByText('Se renueva el 1 de enero. Aviso al 80 % (US$ 120,00).')).toBeTruthy();
  });

  it('keeps every white box marked and the two breakdowns in one equal-height row', async () => {
    await renderPage();
    const byApp = (await screen.findByRole('heading', { name: 'Por app' })).closest('section') as HTMLElement;
    const byModel = screen.getByRole('heading', { name: 'Por modelo' }).closest('section') as HTMLElement;
    expect(byApp.parentElement?.hasAttribute('data-setup-row')).toBe(true);
    expect(byModel.parentElement).toBe(byApp.parentElement);
    for (const title of ['Por app', 'Por modelo', 'Consumo por persona', 'Presupuesto', 'Al llegar al tope', 'Modelos']) {
      const section = (await screen.findByRole('heading', { level: 2, name: title })).closest('section') as HTMLElement;
      expect(section.matches('[data-setup-box]') || section.querySelector('[data-setup-box]') !== null).toBe(true);
    }
  });

  it('draws the daily spend of the month with the budget pace and the projection, with a table for screen readers', async () => {
    await renderPage();
    const chart = await screen.findByRole('img', { name: /^Gasto diario de diciembre/ });
    expect(chart.textContent).toContain(
      'Gasto diario de diciembre: US$ 41,20 hasta el día 13 y US$ 103,18 proyectados a fin de mes, con un ritmo de presupuesto de US$ 4,84 por día.',
    );
    expect(screen.getByText('Ritmo del tope: US$ 4,84 por día')).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Gasto por día, diciembre' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(32); // header + 31 days of December
    const day = (n: number) => within(rows[n]).getAllByRole('cell').map((c) => c.textContent);
    expect(day(10)).toEqual(['10', 'US$ 6,00', 'Real']);
    expect(day(13)).toEqual(['13', 'US$ 1,10', 'Real']);
    expect(day(14)).toEqual(['14', 'US$ 4,16', 'Proyección']); // a Monday: the weekday pace
    expect(day(19)).toEqual(['19', 'US$ 0,95', 'Proyección']); // a Saturday: the weekend pace
    expect(chart.querySelectorAll('rect')).toHaveLength(31);
  });

  it('splits the spend by model (principal and ahorro), with the model names from the catalogue', async () => {
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    await within(list).findByText('OpenAI: GPT-6 Luna');
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Modelo principal'),
      expect.stringContaining('Otro modelo'),
      expect.stringContaining('Modelo de ahorro'),
    ]);
    expect(within(rows[0]).getByText('US$ 24,10')).toBeTruthy();
    expect(rows[0].textContent).toContain('58 %');
    expect(rows[0].textContent).toContain('14.200 llamadas');
    expect(within(rows[1]).getByText('US$ 11,30')).toBeTruthy();
    expect(within(rows[2]).getByText('US$ 5,80')).toBeTruthy();
    // Modelos is a section of this very page now: the link jumps to it, it does not leave.
    expect(screen.getByRole('link', { name: 'Ver modelo' }).getAttribute('href')).toBe('#modelos');
    // The deep model is not a role anymore: it is just another model.
    expect(screen.queryByText(/Profundo/)).toBeNull();
  });

  it('for an account without the models grant has no link to Modelos and never asks for the catalogue', async () => {
    await renderPage(false);
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    expect(screen.queryByRole('link', { name: 'Ver modelo' })).toBeNull();
    // Without the catalogue the ids are shown as they are.
    expect(within(list).getByText('openai/gpt-6-luna')).toBeTruthy();
    expect(api.urls).not.toContain('/api/setup/vantios/models');
    expect(api.urls).toContain('/api/setup/vantios/usage');
  });

  it('calls a model that is neither the principal nor the savings one "Otro modelo", and lists a shared one under both', async () => {
    api.settings = { ...SETTINGS, lightModel: 'openai/gpt-6-luna', standardModel: 'openai/gpt-6-luna' };
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    expect(within(list).getByText(/Modelo principal y Modelo de ahorro/)).toBeTruthy();
    expect(within(list).getAllByText(/Otro modelo/)).toHaveLength(2);
  });

  it('lists every person with their spend and their share of the total, and no per-person cap', async () => {
    await renderPage();
    const table = await screen.findByRole('table', { name: 'Consumo del mes por persona' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const julian = within(table).getByRole('rowheader', { name: 'Julián Benítez' }).closest('tr') as HTMLElement;
    expect(within(julian).getByText('US$ 21,60')).toBeTruthy();
    expect(within(julian).getByText('52 %')).toBeTruthy();
    expect(within(julian).getByRole('progressbar', { name: 'Parte del gasto de Julián Benítez' }).getAttribute('aria-valuenow')).toBe('52');
    const camila = within(table).getByRole('rowheader', { name: 'Camila Ferreyra' }).closest('tr') as HTMLElement;
    expect(within(camila).getByText('30 %')).toBeTruthy();
    // The per-person cap is hidden: no column, no status, no field.
    expect(VANTIOS_USER_CAP_UI_ENABLED).toBe(false);
    expect(within(table).queryByRole('columnheader', { name: 'Tope' })).toBeNull();
    expect(screen.queryByText(/Sin tope/)).toBeNull();
    expect(screen.queryByText(/Tope alcanzado/)).toBeNull();
    expect(screen.queryByLabelText(/Tope mensual por persona/)).toBeNull();
  });

  it('explains the two policies for reaching the budget and previews how the saved light model answers', async () => {
    await renderPage();
    const degrade = screen.getByRole('radio', { name: /Seguir con un modelo más económico/ }) as HTMLInputElement;
    expect(degrade.checked).toBe(true);
    expect(await screen.findByText(/menos capacidad \(Google: Gemini 2\.5 Flash Lite\)/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Pausar VantiOS/ }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/no gasta nada más hasta el 1 del mes siguiente/)).toBeTruthy();
    expect(screen.getByText('Con este presupuesto hoy: el cliente está dentro del aviso.')).toBeTruthy();
    expect(bar()).toBeNull();
  });

  it('warns while the budget is crossed, with what happens next, and follows the policy being chosen', async () => {
    await renderPage();
    fireEvent.change(budget(), { target: { value: '45' } });
    expect(
      screen.getByText(
        'Tu equipo usó el 91 % del tope mensual (US$ 41,20 de US$ 45,00). Al llegar al 100 %, VantiOS va a responder con el modelo ligero.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Con este presupuesto hoy: 1 aviso activo.')).toBeTruthy();
    expect(screen.getByText('Supera el presupuesto')).toBeTruthy();
    expect(within(kpi('Proyección a fin de mes')).getByText('US$ 58,18 más que el tope')).toBeTruthy();

    fireEvent.change(budget(), { target: { value: '40' } });
    expect(
      screen.getByText('El cliente llegó al presupuesto de US$ 40,00. VantiOS responde con el modelo ligero hasta el 1 de enero.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Pausar VantiOS/ }));
    expect(
      screen.getByText('El cliente llegó al presupuesto de US$ 40,00. VantiOS está en pausa para todos hasta el 1 de enero.'),
    ).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Consumo del mes' }).getAttribute('aria-valuenow')).toBe('100');
  });

  it('stores the budget in whole cents, the alert threshold and the policy; saving keeps the stored per-person cap untouched', async () => {
    api.settings = { ...SETTINGS, userMonthlyCapCents: 2500 };
    await renderPage();
    expect(budget().value).toBe('150,00');
    // With the per-person cap hidden there is nothing to edit it with.
    expect(screen.queryByLabelText('Tope mensual por persona (opcional)')).toBeNull();

    fireEvent.change(budget(), { target: { value: '1.234,5' } });
    fireEvent.blur(budget());
    expect(budget().value).toBe('1.234,50');
    fireEvent.change(screen.getByLabelText('Avisar al llegar a (%)'), { target: { value: '70' } });
    fireEvent.click(screen.getByRole('radio', { name: /Pausar VantiOS/ }));
    expect(bar()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración de VantiOS guardada');

    expect(api.puts).toHaveLength(1);
    expect(api.puts[0]).toEqual({
      ...SETTINGS,
      monthlyBudgetCents: 123450,
      warnAtPercent: 70,
      onLimit: 'pause',
      userMonthlyCapCents: 2500,
    });
    expect(Number.isInteger(api.puts[0].monthlyBudgetCents)).toBe(true);
    expect(bar()).toBeNull();
  });

  it('keeps "no cap" as null when nobody ever set one, and never omits the field', async () => {
    await renderPage();
    fireEvent.change(budget(), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect('userMonthlyCapCents' in api.puts[0]).toBe(true);
    expect(api.puts[0].userMonthlyCapCents).toBeNull();
  });

  it('refuses text that is not an amount and never sends it; a server error shows under the field and keeps the bar', async () => {
    await renderPage();
    fireEvent.change(budget(), { target: { value: '12,345' } });
    fireEvent.blur(budget());
    const error = screen.getByText('Ingresá un monto válido, por ejemplo 150,00.');
    expect(budget().getAttribute('aria-describedby')).toContain(error.id);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(api.puts).toHaveLength(0));

    api.putReply = () =>
      json({ code: 'VALIDATION_ERROR', errors: [{ pointer: '/warnAtPercent', detail: 'El aviso debe estar entre 1 y 100.' }] }, 422);
    fireEvent.change(budget(), { target: { value: '99' } });
    fireEvent.change(screen.getByLabelText('Avisar al llegar a (%)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    const detail = await screen.findByText('El aviso debe estar entre 1 y 100.');
    expect(screen.getByLabelText('Avisar al llegar a (%)').getAttribute('aria-describedby')).toContain(detail.id);
    expect(bar()).not.toBeNull();
  });

  it('shows empty states in a month without usage', async () => {
    api.usage = EMPTY_USAGE;
    await renderPage();
    await screen.findByText('Todavía no hay consumo este mes');
    expect(screen.getByText('Sin llamadas a modelos este mes')).toBeTruthy();
    expect(screen.getByText('Nadie usó VantiOS este mes')).toBeTruthy();
    expect(within(kpi('Proyección a fin de mes')).getByText('—')).toBeTruthy();
    expect(screen.getByText('Sin datos todavía')).toBeTruthy();
    expect(screen.getByText('Con este presupuesto, nada está afectado todavía.')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /^Gasto diario/ })).toBeNull();
  });

  it('keeps the budget form when the usage cannot be loaded', async () => {
    const base = api.usage;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/settings')) return json(SETTINGS);
        if (url.endsWith('/usage')) return json({ message: 'boom' }, 500);
        return json(base.byModel.length ? { source: 'openrouter', fetchedAt: '2026-12-13T12:00:00Z', models: [] } : {});
      }),
    );
    await renderPage();
    expect((await screen.findByText('No se pudo cargar el consumo del mes.')).getAttribute('role')).toBe('alert');
    expect(budget().value).toBe('150,00');
    expect(screen.queryByText('Presupuesto usado')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });

  it('shows a notice instead of the page without setup:manage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'forbidden', code: 'FORBIDDEN' }, 403)));
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosUsagePage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso para configurar VantiOS');
    expect(screen.queryByLabelText('Presupuesto mensual del cliente (USD)')).toBeNull();
  });
});

// The models of VantiOS live in Consumo y topes (S7), next to the budget policy that decides when the
// savings model answers. Only for an account holding `tool.vantios-models:execute`.
describe('Setup > VantiOS > Consumo y topes > Modelos', () => {
  const section = () => screen.getByRole('region', { name: 'Modelos' });
  const picker = (name: string) => within(section()).getByRole('group', { name });
  const savedBar = () => within(section()).queryByRole('button', { name: 'Guardar modelos' });

  async function renderWithModels() {
    await renderPage(true);
    await screen.findByRole('searchbox', { name: 'Modelo principal' });
  }

  it('shows both models with their pickers, and says when the savings one is used, in terms of the budget policy', async () => {
    await renderWithModels();
    expect(within(section()).getByRole('heading', { level: 2, name: 'Modelos' })).toBeTruthy();
    expect(section().id).toBe('modelos');
    expect(screen.getByRole('searchbox', { name: 'Modelo de ahorro' })).toBeTruthy();
    expect(within(picker('Modelo principal')).getByTestId(/-chosen$/).textContent).toContain('OpenAI: GPT-6 Luna');
    expect(within(picker('Modelo de ahorro')).getByTestId(/-chosen$/).textContent).toContain('Gemini 2.5 Flash Lite');
    expect(within(section()).getByText(/Responde todos los pedidos/)).toBeTruthy();
    const helper = within(section()).getByText(/Solo se usa cuando se llega al presupuesto/);
    expect(helper.textContent).toContain('Al llegar al tope');
    expect(helper.textContent).toContain('Seguir con un modelo más económico');
    // Nothing to save yet, and the deep model is nowhere.
    expect(savedBar()).toBeNull();
    expect(screen.queryByText(/Profundo/)).toBeNull();
  });

  it('sits in the same page as the budget policy, which is untouched', async () => {
    await renderWithModels();
    expect(screen.getByRole('radiogroup', { name: 'Al llegar al tope' })).toBeTruthy();
    expect(budget().value).toBe('150,00');
  });

  it('is hidden without the models grant: no section, no request for its models or catalogue', async () => {
    await renderPage(false);
    await screen.findByRole('list', { name: 'Gasto por modelo' });
    expect(screen.queryByRole('region', { name: 'Modelos' })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(api.urls).not.toContain('/api/setup/vantios/models-settings');
    expect(api.urls).not.toContain('/api/setup/vantios/models');
    expect(budget()).toBeTruthy();
  });

  it('is hidden when the server says the account lacks the grant (403), and the rest of the page works', async () => {
    api.modelsSettingsReply = () => json({ code: 'FORBIDDEN', detail: 'missing capability tool.vantios-models:execute' }, 403);
    await renderPage(true);
    await screen.findByRole('list', { name: 'Gasto por modelo' });
    await waitFor(() => expect(api.urls).toContain('/api/setup/vantios/models-settings'));
    expect(screen.queryByRole('region', { name: 'Modelos' })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(budget()).toBeTruthy();
  });

  it('choosing a model only marks it; Guardar modelos sends the two models to their own endpoint and nothing else', async () => {
    api.settings = { ...SETTINGS, userMonthlyCapCents: 2500 };
    await renderWithModels();
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Vendor: Free/ }));
    expect(within(picker('Modelo principal')).getByTestId(/-chosen$/).textContent).toContain('Vendor: Free');
    expect(api.modelsPuts).toHaveLength(0);
    expect(within(section()).getByText('Cambios sin guardar')).toBeTruthy();
    // The budget bar is the page's own: choosing a model does not make the budget dirty.
    expect(bar()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelos' }));
    await screen.findByText('Modelos de VantiOS guardados');
    expect(api.modelsPuts).toEqual([{ standardModel: 'vendor/free-model', lightModel: 'google/gemini-2.5-flash-lite' }]);
    expect(api.puts).toHaveLength(0);
    expect(JSON.stringify(api.modelsPuts)).not.toContain('deep');
    expect(savedBar()).toBeNull();
  });

  it('saving the budget afterwards keeps the models just saved (the settings PUT carries them too)', async () => {
    await renderWithModels();
    fireEvent.click(within(picker('Modelo de ahorro')).getByRole('button', { name: /Vendor: Free/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelos' }));
    await screen.findByText('Modelos de VantiOS guardados');

    fireEvent.change(budget(), { target: { value: '200,00' } });
    fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(api.puts).toHaveLength(1);
    expect(api.puts[0]).toMatchObject({
      monthlyBudgetCents: 20000,
      standardModel: MODELS_SETTINGS.standardModel,
      lightModel: 'vendor/free-model',
    });
  });

  it('Descartar goes back to the saved models without saving anything', async () => {
    await renderWithModels();
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Vendor: Free/ }));
    fireEvent.click(within(section()).getByRole('button', { name: 'Descartar' }));
    expect(within(picker('Modelo principal')).getByTestId(/-chosen$/).textContent).toContain('OpenAI: GPT-6 Luna');
    expect(savedBar()).toBeNull();
    expect(api.modelsPuts).toHaveLength(0);
  });

  it('shows the server error under the field and keeps the choice when the model is refused', async () => {
    api.modelsPutReply = () =>
      json(
        {
          code: 'VALIDATION_ERROR',
          errors: [{ pointer: '/standardModel', detail: 'El modelo principal «x/y» no está en el catálogo de modelos. Elegí uno de la lista.' }],
        },
        400,
      );
    await renderWithModels();
    fireEvent.click(within(picker('Modelo principal')).getByRole('button', { name: /Vendor: Free/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar modelos' }));
    const error = await screen.findByText(/«x\/y» no está en el catálogo de modelos/);
    expect(screen.getByRole('searchbox', { name: 'Modelo principal' }).getAttribute('aria-describedby')).toContain(error.id);
    expect(savedBar()).not.toBeNull();
  });

  it('falls back to typing the id when the catalogue cannot be loaded', async () => {
    api.modelsReply = () => json({ message: 'boom' }, 500);
    await renderPage(true);
    const input = (await screen.findByRole('textbox', { name: 'Modelo principal' })) as HTMLInputElement;
    expect(input.type).toBe('text');
    expect(within(section()).getAllByText(/No se pudo cargar el catálogo de modelos/).length).toBeGreaterThan(0);
  });

  it('keeps the cost estimate as a collapsed option: closed by default, and it prices this month\'s tokens with another model', async () => {
    await renderWithModels();
    expect(screen.queryByLabelText('Modelo a comparar')).toBeNull();
    const toggle = within(section()).getByRole('button', { name: 'Comparar el costo con otro modelo' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(screen.getByLabelText('Modelo a comparar'), { target: { value: 'google/gemini-2.5-pro' } });
    const result = within(section()).getByRole('status');
    expect(result.textContent).toContain('Gemini 2.5 Pro');
    expect(result.textContent).toContain('US$ 891,54');
    expect(result.textContent).toContain('+US$ 831,18 por mes');
    expect(result.textContent).toContain('superaría el presupuesto');
    // Comparing is not choosing: nothing to save.
    expect(savedBar()).toBeNull();
  });
});
