// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { CompanyAiUsagePage } from '../AiUsagePages';
import { VANTIOS_USER_CAP_UI_ENABLED } from '../flags';
import { AI_COMPANY, EMPTY_USAGE, USAGE, SETTINGS, cap, json, stubVantiosApi, type Api } from './fixtures';

let api: Api;
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

beforeEach(() => {
  api = stubVantiosApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ALL = ['vantios', 'arconte', 'sellium-chat'];

async function renderPage({ modules = ALL, canChooseModels = true } = {}) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <CompanyAiUsagePage modules={modules} canChooseModels={canChooseModels} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('heading', { name: 'Tope general' });
}

const box = () => document.getElementById('caps') as HTMLElement;
const facts = () => [...box().querySelectorAll('dl > div')].map((d) => [...d.children].map((c) => c.textContent));
const open = (name = 'Cambiar') => {
  fireEvent.click(within(box()).getByRole('button', { name }));
  return screen.getByRole('dialog', { name: 'Tope general' });
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
const amount = () => screen.getByLabelText('Tope por mes') as HTMLInputElement;
const alertAt = () => screen.getByLabelText('Avisar al llegar a este porcentaje') as HTMLInputElement;
const kpi = (label: string) => screen.getByText(label).parentElement as HTMLElement;
const appRow = (name: string) =>
  within(screen.getByRole('list', { name: 'Gasto y tope de cada aplicación' }))
    .getAllByRole('listitem')
    .find((li) => li.textContent?.startsWith(name)) as HTMLElement;

// December 2026, today Sunday the 13th: US$ 41,20 spent of a US$ 150,00 general cap. The pace of
// the 13 days projects the other 18 to US$ 61,98: US$ 103,18 for the month.
describe('Setup > Aplicaciones > Consumo y topes', () => {
  it('sums up the company month in one navy panel', async () => {
    await renderPage();
    const panel = screen.getByRole('region', { name: 'US$ 41,20 de US$ 150,00' });
    expect(panel.getAttribute('data-setup-panel')).toBe('navy');
    expect(document.querySelectorAll('[data-setup-panel="navy"]')).toHaveLength(1);
    expect(within(panel).getByText('Gastado al 13 de diciembre')).toBeTruthy();
    expect(within(panel).getByText('Dentro del tope')).toBeTruthy();
    expect(within(panel).getByText('12 usos sin costo informado')).toBeTruthy();
    const used = kpi('Tope usado');
    expect(within(used).getByText('27 %')).toBeTruthy();
    expect(within(used).getByRole('progressbar', { name: 'Consumo del mes' }).getAttribute('aria-valuenow')).toBe('27');
    expect(within(used).getByText('Pasó el 41 % del mes')).toBeTruthy();
    expect(within(kpi('Proyección a fin de mes')).getByText('US$ 103,18')).toBeTruthy();
    expect(within(kpi('Proyección a fin de mes')).getByText('US$ 46,82 menos que el tope')).toBeTruthy();
    expect(within(kpi('Quedan')).getByText('US$ 108,80')).toBeTruthy();
    expect(within(kpi('Quedan')).getByText('Unos US$ 6,04 por día')).toBeTruthy();
    expect(within(kpi('Lo que más gasta')).getByText('59 %')).toBeTruthy();
    expect(within(kpi('Lo que más gasta')).getByText('Arconte · US$ 24,70')).toBeTruthy();
    expect(screen.getByText('Ritmo del tope: US$ 4,84 por día')).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Gasto por día, diciembre' });
    expect(within(table).getAllByRole('row')).toHaveLength(32);
  });

  it('without a cap shows nothing that depends on one', async () => {
    api.ai = { ...AI_COMPANY, cap: undefined, generalCap: undefined };
    await renderPage();
    const panel = screen.getByRole('region', { name: 'US$ 41,20' });
    expect(within(panel).getByText('Sin tope')).toBeTruthy();
    expect(screen.queryByText('Tope usado')).toBeNull();
    expect(screen.queryByText('Quedan')).toBeNull();
    expect(screen.queryByRole('progressbar', { name: 'Consumo del mes' })).toBeNull();
    expect(screen.queryByText(/Ritmo del tope/)).toBeNull();
    expect(screen.queryByText(/que el tope/)).toBeNull();
    expect(within(kpi('Proyección a fin de mes')).getByText('US$ 103,18')).toBeTruthy();
    expect(facts()).toEqual([['Tope', 'Sin tope', 'No hay un máximo para el mes']]);
    expect(within(box()).getByRole('button', { name: 'Poner tope' })).toBeTruthy();
  });

  it('never shows a month without a reported cost as free, and omits the figures it has no data for', async () => {
    api.ai = { ...AI_COMPANY, costMicroUsd: 0, companyCostMicroUsd: 0, uses: 12, unknownCostUses: 12, byDay: [], byApp: [] };
    await renderPage();
    const panel = screen.getByRole('region', { name: 'Sin costo informado' });
    expect(panel.textContent).not.toContain('US$ 0,00');
    expect(within(panel).getByText('12 usos sin costo informado')).toBeTruthy();
    expect(screen.queryByText('Proyección a fin de mes')).toBeNull();
    expect(screen.queryByText('Lo que más gasta')).toBeNull();
    expect(screen.queryByText('Tope usado')).toBeNull();
    expect(screen.queryByRole('img', { name: /^Gasto diario/ })).toBeNull();
  });

  it('lists each application with its spend and cap, linked to its page', async () => {
    await renderPage();
    const arconte = appRow('Arconte');
    expect(arconte.textContent).toContain('US$ 24,70');
    expect(arconte.textContent).toContain('59 % del gasto');
    expect(arconte.textContent).toContain('Tope de US$ 50,00');
    expect(arconte.textContent).toContain('Usado al 49 %. Al llegar, avisa y sigue');
    expect(within(arconte).getByRole('link', { name: 'Arconte' }).getAttribute('href')).toBe('/setup/arconte/consumo');
    expect(within(arconte).getByRole('button', { name: 'Cambiar el tope de Arconte' })).toBeTruthy();
    const sellium = appRow('Sellium');
    expect(sellium.textContent).toContain('Sin tope propio');
    expect(sellium.textContent).toContain('Suma para el general');
    expect(within(sellium).getByRole('link', { name: 'Sellium' }).getAttribute('href')).toBe('/setup/sellium/consumo');
    expect(within(sellium).getByRole('button', { name: 'Poner tope a Sellium' })).toBeTruthy();
    const vantios = appRow('VantiOS');
    expect(vantios.textContent).toContain('12 usos sin costo informado');
    expect(within(vantios).getByRole('link', { name: 'VantiOS' }).getAttribute('href')).toBe(
      '/setup/administracion/vantios-consumo',
    );
  });

  it('never shows as free a model or a person whose uses came without a cost', async () => {
    const nothing = { costMicroUsd: 0, costCents: 0, unknownCostUses: 24 };
    api.usage = {
      ...USAGE,
      byModel: [...USAGE.byModel, { ...USAGE.byModel[0], ...nothing, model: 'unknown', calls: 24, tokensIn: 0, tokensOut: 0 }],
      users: [...USAGE.users, { ...USAGE.users[0], ...nothing, userId: 'u9', name: 'Sofía Paz' }],
    };
    await renderPage();
    const model = (await screen.findByText('Modelo sin informar')).closest('li') as HTMLElement;
    expect(model.textContent).toContain('Sin costo informado');
    const person = (await screen.findByText('Sofía Paz')).closest('tr') as HTMLElement;
    expect(person.textContent).toContain('24 usos sin costo informado');
    for (const row of [model, person]) expect(row.textContent).not.toMatch(/US\$|unknown|0 %/);
  });

  it('on a phone, tells a person without a cost, one with part of it and one with all of it apart', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(340);
    const someone = USAGE.users[0];
    api.usage = {
      ...USAGE,
      users: [
        { ...someone, unknownCostUses: 5 },
        USAGE.users[1],
        { ...someone, userId: 'u9', name: 'Sofía Paz', costMicroUsd: 0, costCents: 0, unknownCostUses: 1 },
      ],
    };
    await renderPage();
    const people = (await screen.findByRole('heading', { name: 'Consumo por persona' })).closest('section') as HTMLElement;
    await waitFor(() => expect(within(people).queryByRole('table')).toBeNull());
    const card = (name: string) => within(people).getByText(name).closest('li, [role=listitem]')?.textContent;
    expect(card('Sofía Paz')).toContain('Sin costo informado');
    expect(card('Sofía Paz')).toContain('1 uso sin costo informado');
    expect(card('Sofía Paz')).not.toMatch(/US\$|%/);
    expect(card('Julián Benítez')).toContain('US$ 21,60');
    expect(card('Julián Benítez')).toContain('5 usos sin costo informado');
    expect(card('Camila Ferreyra')).not.toContain('sin costo');
    width.mockRestore();
  });

  it('writes no name when the cheaper model cannot be read', async () => {
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/vantios/settings') ? Promise.resolve(json({}, 500)) : base(input, init),
    );
    await renderPage();
    expect(facts()[2]).toEqual(['Al llegar al tope', 'VantiOS sigue con un modelo más económico', 'Las demás aplicaciones siguen']);
  });

  it('says in the window that the general cap only changes VantiOS', async () => {
    await renderPage();
    expect(within(open()).getByText('Solo cambia VantiOS. Las demás aplicaciones siguen.')).toBeTruthy();
  });

  it('has no button and no link for an application the company no longer has', async () => {
    await renderPage({ modules: ['vantios'] });
    const arconte = appRow('Arconte');
    expect(within(arconte).queryByRole('button')).toBeNull();
    expect(within(arconte).queryByRole('link')).toBeNull();
  });

  it('without permission to change there is no button at all', async () => {
    api.ai = { ...AI_COMPANY, canChange: false };
    await renderPage();
    expect(screen.queryByRole('button', { name: /Cambiar|Poner tope/ })).toBeNull();
    expect(facts()[0][1]).toBe('US$ 150,00');
  });

  it('opens the window of an application from its row, and saves only that cap', async () => {
    await renderPage();
    fireEvent.click(within(appRow('Sellium')).getByRole('button', { name: 'Poner tope a Sellium' }));
    const dialog = screen.getByRole('dialog', { name: 'Tope de Sellium' });
    expect((within(dialog).getByRole('radio', { name: /^Sin tope/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).queryByLabelText('Tope por mes')).toBeNull();
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Con tope/ }));
    expect((within(dialog).getByRole('radio', { name: /^Avisar y seguir/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText('Deja de contestar y pide una persona')).toBeTruthy();
    fireEvent.change(amount(), { target: { value: '20' } });
    save();
    await screen.findByText('Tope de Sellium guardado');
    expect(api.capWrites).toEqual([{ method: 'PUT', scope: 'sellium', body: cap(2000, 'warn') }]);
    await waitFor(() => expect(appRow('Sellium').textContent).toContain('Tope de US$ 20,00'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.puts).toHaveLength(0);
  });

  it('says the general cap in three facts', async () => {
    await renderPage();
    await within(box()).findByText(/^Google: Gemini 2\.5 Flash Lite\./);
    expect(facts()).toEqual([
      ['Tope', 'US$ 150,00', 'Vuelve a cero el 1 de enero'],
      ['Aviso', 'Al 80\u00a0%', 'Cuando se gasten US$ 120,00'],
      ['Al llegar al tope', 'VantiOS sigue con un modelo más económico', 'Google: Gemini 2.5 Flash Lite. Las demás aplicaciones siguen'],
    ]);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('says that VantiOS pauses, and until when', async () => {
    api.ai = { ...AI_COMPANY, cap: cap(15000, 'pause'), generalCap: cap(15000, 'pause') };
    await renderPage();
    expect(facts()[2]).toEqual(['Al llegar al tope', 'VantiOS se pausa', 'Vuelve el 1 de enero. Las demás aplicaciones siguen']);
  });

  it('without VantiOS the general cap only warns, and nothing about VantiOS is asked', async () => {
    await renderPage({ modules: ['arconte'] });
    expect(facts()[2]).toEqual(['Al llegar al tope', 'Avisa y sigue', 'No se corta nada']);
    const dialog = open();
    expect(within(dialog).queryByRole('radio', { name: /Pausar VantiOS/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Por modelo' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Consumo por persona' })).toBeNull();
    expect(api.urls.filter((u) => u.startsWith('/api/setup/vantios'))).toEqual([]);
  });

  it.each([
    [4500, 'degrade', 'Va a superar el tope', 'Se usó el 91 % del tope general del mes (US$ 41,20 de US$ 45,00). Al llegar al 100 %, VantiOS va a responder con el modelo económico.'],
    [4000, 'degrade', 'Se llegó al tope', 'Se llegó al tope general de US$ 40,00. VantiOS responde con el modelo económico hasta el 1 de enero.'],
    [4000, 'pause', 'Se llegó al tope', 'Se llegó al tope general de US$ 40,00. VantiOS está en pausa para todos hasta el 1 de enero.'],
  ])('warns with a general cap of %i cents and «%s»', async (cents, onLimit, status, notice) => {
    api.ai = { ...AI_COMPANY, cap: cap(cents, onLimit), generalCap: cap(cents, onLimit) };
    await renderPage();
    expect(screen.getByText(notice)).toBeTruthy();
    expect(within(document.querySelector('[data-setup-panel]') as HTMLElement).getByText(status)).toBeTruthy();
  });

  it('a cap of zero is reached, not absent', async () => {
    api.ai = { ...AI_COMPANY, cap: cap(0, 'pause'), generalCap: cap(0, 'pause') };
    await renderPage();
    expect(screen.getByText('Se llegó al tope general de US$ 0,00. VantiOS está en pausa para todos hasta el 1 de enero.')).toBeTruthy();
    expect(within(kpi('Tope usado')).getByText('100 %')).toBeTruthy();
    expect(facts()[0][1]).toBe('US$ 0,00');
  });

  it('in the window, tells what saving changes today and only then', async () => {
    await renderPage();
    const dialog = open();
    expect(within(dialog).getByRole('status').textContent).toBe('');
    fireEvent.change(amount(), { target: { value: '45' } });
    expect(within(dialog).getByRole('status').textContent).toBe(
      'Este mes ya se gastaron US$ 41,20: el aviso aparece apenas guardes.',
    );
    expect(within(dialog).getByText('Son US$ 36,00. Lo ven quienes pueden ver el consumo.')).toBeTruthy();
    fireEvent.change(amount(), { target: { value: '40' } });
    expect(within(dialog).getByRole('status').textContent).toBe(
      'Este mes ya se gastaron US$ 41,20: con este tope, VantiOS pasa al modelo económico apenas guardes.',
    );
    fireEvent.click(within(dialog).getByRole('radio', { name: /Pausar VantiOS/ }));
    expect(within(dialog).getByRole('status').textContent).toBe(
      'Este mes ya se gastaron US$ 41,20: con este tope, VantiOS se pausa apenas guardes.',
    );
    expect(facts()[0][1]).toBe('US$ 150,00');
  });

  it('stores whole cents, the alert and the policy, closes and shows the new cap', async () => {
    await renderPage();
    open();
    expect(amount().value).toBe('150,00');
    fireEvent.change(amount(), { target: { value: '1.234,5' } });
    fireEvent.blur(amount());
    expect(amount().value).toBe('1.234,50');
    fireEvent.change(alertAt(), { target: { value: '70' } });
    fireEvent.click(screen.getByRole('radio', { name: /Pausar VantiOS/ }));
    save();
    await screen.findByText('Tope general guardado');
    expect(api.capWrites).toEqual([{ method: 'PUT', scope: 'general', body: cap(123450, 'pause', 70) }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(facts().map((f) => f[1])).toEqual(['US$ 1.234,50', 'Al 70\u00a0%', 'VantiOS se pausa']));
    expect(api.puts).toHaveLength(0);
  });

  it('«Sin tope» removes the cap', async () => {
    await renderPage();
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Sin tope/ }));
    save();
    await screen.findByText('Tope general quitado');
    expect(api.capWrites).toEqual([{ method: 'DELETE', scope: 'general', body: undefined }]);
    await waitFor(() => expect(facts()).toEqual([['Tope', 'Sin tope', 'No hay un máximo para el mes']]));
  });

  it('closes without sending when nothing changed, and asks before losing a change', async () => {
    await renderPage();
    open();
    save();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.capWrites).toHaveLength(0);
    open();
    fireEvent.change(amount(), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Seguir editando' }));
    await waitFor(() => expect(amount().value).toBe('200'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.capWrites).toHaveLength(0);
    open();
    expect(amount().value).toBe('150,00');
  });

  it('refuses text that is not an amount; a server error shows under its field and the window stays', async () => {
    await renderPage();
    open();
    fireEvent.change(amount(), { target: { value: '12,345' } });
    fireEvent.blur(amount());
    const error = screen.getByText('Ingresá un monto válido, por ejemplo 150,00.');
    expect(amount().getAttribute('aria-describedby')).toContain(error.id);
    save();
    await waitFor(() => expect(api.capWrites).toHaveLength(0));
    api.capReply = () =>
      json({ code: 'VALIDATION_ERROR', errors: [{ pointer: '/warnAtPercent', detail: 'El aviso debe estar entre 1 y 100.' }] }, 400);
    fireEvent.change(amount(), { target: { value: '99' } });
    fireEvent.change(alertAt(), { target: { value: '0' } });
    save();
    const detail = await screen.findByText('El aviso debe estar entre 1 y 100.');
    expect(alertAt().getAttribute('aria-describedby')).toContain(detail.id);
    expect(screen.getByRole('dialog', { name: 'Tope general' })).toBeTruthy();
    expect(facts()[0][1]).toBe('US$ 150,00');
  });

  it('splits the month by model and by person, from the VantiOS usage', async () => {
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    await within(list).findByText('OpenAI: GPT-6 Luna');
    expect(within(list).getAllByRole('listitem').map((r) => r.textContent)).toEqual([
      expect.stringContaining('principal'),
      expect.stringContaining('otro modelo'),
      expect.stringContaining('económico'),
    ]);
    expect(screen.getByRole('link', { name: 'Ver modelo' }).getAttribute('href')).toBe('/setup/administracion/vantios-modelo');
    const table = await screen.findByRole('table', { name: 'Consumo del mes por persona' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(3);
    const julian = within(table).getByRole('rowheader', { name: 'Julián Benítez' }).closest('tr') as HTMLElement;
    expect(within(julian).getByRole('link', { name: 'Julián Benítez' }).getAttribute('href')).toBe(
      '/setup/administracion/users?usuario=u1',
    );
    expect(within(julian).getByText('52 %')).toBeTruthy();
    expect(VANTIOS_USER_CAP_UI_ENABLED).toBe(false);
    expect(within(table).queryByRole('columnheader', { name: 'Tope' })).toBeNull();
  });

  it('for an account without the models grant has no link to Modelos and never asks for the catalogue', async () => {
    await renderPage({ canChooseModels: false });
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    expect(screen.queryByRole('link', { name: 'Ver modelo' })).toBeNull();
    expect(within(list).getByText('openai/gpt-6-luna')).toBeTruthy();
    expect(api.urls).not.toContain('/api/setup/vantios/models');
  });

  it('calls a shared model both, and lists the rest as «otro modelo»', async () => {
    api.settings = { ...SETTINGS, lightModel: 'openai/gpt-6-luna', standardModel: 'openai/gpt-6-luna' };
    await renderPage();
    const list = await screen.findByRole('list', { name: 'Gasto por modelo' });
    expect(within(list).getByText(/principal y económico/)).toBeTruthy();
    expect(within(list).getAllByText(/otro modelo/)).toHaveLength(2);
  });

  it('shows empty states in a month without usage', async () => {
    api.ai = { ...AI_COMPANY, costMicroUsd: 0, companyCostMicroUsd: 0, uses: 0, unknownCostUses: 0, byDay: [], byKind: [], byApp: [] };
    api.usage = EMPTY_USAGE;
    await renderPage();
    expect(screen.getByText('Todavía no hay consumo este mes')).toBeTruthy();
    expect(screen.getByText('Sin datos todavía')).toBeTruthy();
    expect(await screen.findByText('Sin llamadas a modelos este mes')).toBeTruthy();
    expect(screen.getByText('Sin consumo por persona este mes')).toBeTruthy();
    expect(screen.queryByText('Proyección a fin de mes')).toBeNull();
  });

  it('loads, fails with «Reintentar» and tells a 403 apart', async () => {
    api.aiStatus = 500;
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <CompanyAiUsagePage modules={ALL} />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect(screen.getByText('Cargando consumo…')).toBeTruthy();
    expect((await screen.findByText('No se pudo cargar el consumo del mes.')).getAttribute('role')).toBe('alert');
    api.aiStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByRole('heading', { name: 'Tope general' });
    cleanup();
    api.aiStatus = 403;
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <CompanyAiUsagePage modules={ALL} />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe('No tenés permiso para ver el consumo.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
