// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { AppAiUsagePage } from '../AiUsagePages';
import { VantiosUsagePage } from '../VantiosUsagePage';
import { AI_COMPANY, USAGE, aiApp, cap, kind, stubVantiosApi, type Api } from './fixtures';

let api: Api;
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

beforeEach(() => {
  replace.mockClear();
  window.location.hash = '';
  api = stubVantiosApi();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderApp(app: 'arconte' | 'sellium' | 'vantios') {
  render(
    <QueryTestWrapper>
      <ToastProvider>{app === 'vantios' ? <VantiosUsagePage canChooseModels /> : <AppAiUsagePage app={app} />}</ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('heading', { level: 2, name: /^Tope de/ });
}

const facts = () =>
  [...document.querySelectorAll('#caps dl > div')].map((d) => [...d.children].map((c) => c.textContent));
const kpi = (label: string) => screen.getByText(label).parentElement as HTMLElement;
const panel = () => document.querySelector('[data-setup-panel]') as HTMLElement;

describe('Setup > an application > Consumo y tope', () => {
  it('shows the application month against its own cap, and what it goes into', async () => {
    api.aiApps.arconte = aiApp('arconte', { cap: cap(2000, 'warn') });
    await renderApp('arconte');
    expect(screen.getByRole('heading', { level: 1, name: 'Consumo y tope de Arconte' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'US$ 10,30 de US$ 20,00' })).toBeTruthy();
    expect(within(kpi('Tope usado')).getByText('51 %')).toBeTruthy();
    expect(within(kpi('Quedan')).getByText('US$ 9,70')).toBeTruthy();
    expect(facts()).toEqual([
      ['Tope', 'US$ 20,00', 'Propio de Arconte. Vuelve a cero el 1 de enero'],
      ['Aviso', 'Al 80\u00a0%', 'Cuando se gasten US$ 16,00'],
      ['Al llegar al tope', 'Avisa y sigue', 'El general, de US$ 150,00, vale siempre'],
    ]);
    const rows = within(screen.getByRole('list', { name: 'En qué gasta Arconte' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Lectura de facturas y documentos88 % · 343 lecturasUS$ 9,10',
      'Consultas a VantiOS desde Arconte11 % · 31 consultasUS$ 1,20',
    ]);
    expect(api.urls).toContain('/api/setup/ai-usage?app=arconte');
    expect(api.urls).not.toContain('/api/setup/vantios/usage');
  });

  it('without a cap of its own shows the share and what is left of the general one', async () => {
    api.aiApps.sellium = aiApp('sellium', {
      byKind: [kind('customer_assistant', 218, 0, 218), kind('chat_summary', 1, 900_000)],
    });
    await renderApp('sellium');
    expect(within(panel()).getByText('Sin tope propio')).toBeTruthy();
    expect(screen.queryByText('Tope usado')).toBeNull();
    expect(screen.queryByText(/Ritmo del tope/)).toBeNull();
    expect(within(kpi('Del gasto de la empresa')).getByText('25 %')).toBeTruthy();
    expect(within(kpi('Del gasto de la empresa')).getByText('US$ 41,20 entre todas las apps')).toBeTruthy();
    expect(within(kpi('Quedan del general')).getByText('US$ 108,80')).toBeTruthy();
    expect(facts()).toEqual([
      ['Tope', 'Solo el general', 'US$ 150,00 entre todas las apps'],
      ['Aviso', 'Al 80\u00a0% del general', 'Cuando se gasten US$ 120,00'],
      ['Al llegar al tope', 'Lo que diga el general', 'Se puede poner uno propio para Sellium'],
    ]);
    const rows = within(screen.getByRole('list', { name: 'En qué gasta Sellium' })).getAllByRole('listitem');
    expect(rows[0].textContent).toContain('Sin costo informado');
    expect(rows[0].textContent).not.toContain('US$ 0,00');
    expect(rows[0].textContent).toContain('218 usos sin costo informado');
    expect(screen.getByRole('button', { name: 'Poner tope' })).toBeTruthy();
  });

  it('with no cap anywhere says only that there is none', async () => {
    api.aiApps.arconte = aiApp('arconte', { generalCap: undefined });
    await renderApp('arconte');
    expect(screen.queryByText(/Quedan/)).toBeNull();
    expect(facts()).toEqual([['Tope', 'Sin tope', 'Arconte no tiene un máximo para el mes']]);
  });

  it.each([
    ['arconte', 'Arconte', 'Frenar la lectura automática', 'Las facturas siguen entrando y se cargan a mano', 'Se llegó al tope de Arconte de US$ 10,00. Arconte no lee documentos solo hasta el 1 de enero: las facturas siguen entrando y se cargan a mano.'],
    ['sellium', 'Sellium', 'Frenar el asistente', 'Deja de contestar y pide una persona', 'Se llegó al tope de Sellium de US$ 10,00. El asistente no contesta los chats y pide una persona hasta el 1 de enero.'],
  ] as const)('says in plain words what stops at the cap of %s', async (app, name, choice, hint, notice) => {
    api.aiApps[app] = aiApp(app, { cap: cap(1000, 'pause') });
    await renderApp(app);
    expect(screen.getByText(notice)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar' }));
    const dialog = screen.getByRole('dialog', { name: `Tope de ${name}` });
    expect((within(dialog).getByRole('radio', { name: new RegExp(`^${choice}`) }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText(hint)).toBeTruthy();
  });

  it('warns near the own cap, saying which', async () => {
    api.aiApps.arconte = aiApp('arconte', { cap: cap(1200, 'warn') });
    await renderApp('arconte');
    expect(
      screen.getByText('Se usó el 85 % del tope de Arconte del mes (US$ 10,30 de US$ 12,00). Al llegar al 100 %, no se corta nada.'),
    ).toBeTruthy();
  });

  it('keeps the VantiOS cost per conversation, never as zero when it is under a cent', async () => {
    api.usage = { ...USAGE, costPerConversation: { conversations: 1, costMicroUsd: 900 } };
    await renderApp('vantios');
    await screen.findByText('Por conversación');
    expect(within(kpi('Por conversación')).getByText('Menos de US$ 0,01')).toBeTruthy();
    expect(
      within(kpi('Por conversación')).getByText(
        'Calculado sobre 1 conversación guardada de este mes. No cuenta las pruebas, la voz ni las búsquedas.',
      ),
    ).toBeTruthy();
  });

  it('warns on the VantiOS page about the general cap too', async () => {
    api.aiApps.vantios = aiApp('vantios', { generalCap: cap(4000, 'pause'), companyCostMicroUsd: AI_COMPANY.costMicroUsd });
    await renderApp('vantios');
    expect(
      screen.getByText('Se llegó al tope general de US$ 40,00. VantiOS está en pausa para todos hasta el 1 de enero.'),
    ).toBeTruthy();
  });

  it('sends an old #modelos link to the general model page, only for who may choose models', async () => {
    window.location.hash = '#modelos';
    await renderApp('vantios');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/setup/administracion/vantios-modelo'));
    cleanup();
    replace.mockClear();
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosUsagePage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Tope de VantiOS' });
    expect(replace).not.toHaveBeenCalled();
  });
});
