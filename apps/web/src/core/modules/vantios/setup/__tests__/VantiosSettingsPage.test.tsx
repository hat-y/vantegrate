// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  VantiosLimitAction,
  type PermissionSet,
  type VantiosActionDto,
  type VantiosModelCatalogDto,
  type VantiosSettingsDto,
  type VantiosUsageDto,
} from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosSettingsPage } from '../VantiosSettingsPage';

const SETTINGS: VantiosSettingsDto = {
  enabled: true,
  displayName: 'VantiOS',
  suggestedQuestions: [
    { appSlug: 'arconte', text: '¿Qué documentos tienen alertas hoy?' },
    { appSlug: 'sellium', text: '¿Cuántos pedidos quedaron sin despachar?' },
  ],
  lightModel: 'google/gemini-2.5-flash-lite',
  standardModel: 'openai/gpt-6-luna',
  deepModel: 'google/gemini-2.5-pro',
  monthlyBudgetCents: 15000,
  warnAtPercent: 80,
  onLimit: VantiosLimitAction.Degrade,
  retentionDays: 90,
  allowAttachments: true,
  maxAttachmentMb: 20,
  allowVoice: true,
  maxVoiceSeconds: 90,
  allowUserHistoryDelete: true,
  redactPii: true,
};

const USAGE: VantiosUsageDto = {
  monthToDateMicroUsd: 41_200_000,
  monthToDateCents: 4120,
  budgetCents: 15000,
  percent: 27,
  warnAtPercent: 80,
  overWarning: false,
  topUsers: [],
  users: [
    { userId: 'u1', name: 'Lucía Fernández', tokens: 1_840_000, costMicroUsd: 12_600_000, costCents: 1260, capReached: false },
    { userId: 'u2', name: 'Martín Acosta', tokens: 1_310_000, costMicroUsd: 9_100_000, costCents: 910, capReached: false },
  ],
  bySource: [
    { source: 'chat_web', tokens: 1, costMicroUsd: 1, costCents: 1850 },
    { source: 'playground', tokens: 1, costMicroUsd: 1, costCents: 480 },
  ],
  monthStart: '2026-12-01',
  today: '2026-12-13',
  daysInMonth: 31,
  byDay: [],
  byModel: [],
};

const MODELS: VantiosModelCatalogDto = {
  source: 'openrouter' as VantiosModelCatalogDto['source'],
  fetchedAt: '2026-12-13T12:00:00Z',
  models: [
    {
      id: 'google/gemini-2.5-pro',
      name: 'Google: Gemini 2.5 Pro',
      contextLength: 1_048_576,
      inputMicroUsdPerMtok: 1_250_000,
      outputMicroUsdPerMtok: 10_000_000,
      inputPriceDisplay: 'US$ 1,25',
      outputPriceDisplay: 'US$ 10,00',
    },
    {
      id: 'openai/gpt-6-luna',
      name: 'OpenAI: GPT-6 Luna',
      contextLength: 400_000,
      inputMicroUsdPerMtok: 100_000,
      outputMicroUsdPerMtok: 500_000,
      inputPriceDisplay: 'US$ 0,10',
      outputPriceDisplay: 'US$ 0,50',
    },
    {
      id: 'vendor/free-model',
      name: 'Vendor: Free',
      inputMicroUsdPerMtok: 0,
      outputMicroUsdPerMtok: 0,
      inputPriceDisplay: 'US$ 0,00',
      outputPriceDisplay: 'US$ 0,00',
    },
  ],
};

const SETS = [
  { id: '1', key: 'ventas', label: 'Ventas', grants: ['tool.vantios:execute'] },
  { id: '2', key: 'admin', label: 'Administrador', grants: ['tool.vantios:execute', 'tool.vantios-usage:execute'] },
] as unknown as PermissionSet[];

const action = (over: Partial<VantiosActionDto> & Pick<VantiosActionDto, 'key' | 'app' | 'label'>): VantiosActionDto =>
  ({
    description: `Descripción de ${over.label}`,
    group: 'A',
    grantKey: `tool.vantios-${over.key.replace('.', '-')}:execute`,
    requiredCapability: 'orders:edit',
    reversible: true,
    riskNote: 'Nota de riesgo.',
    permissionSets: [],
    ...over,
  }) as VantiosActionDto;

// In catalogue order, as the API sends it.
const ACTIONS: VantiosActionDto[] = [
  action({ key: 'arconte.approve_doc', app: 'arconte', label: 'Aprobar documento', reversible: false, riskNote: 'Queda listo para exportar.', permissionSets: [{ key: 'admin', label: 'Administrador' }] }),
  action({ key: 'arconte.reprocess_doc', app: 'arconte', label: 'Reprocesar documento' }),
  action({ key: 'orders.confirm', app: 'orders', label: 'Confirmar pedido', permissionSets: [{ key: 'ventas', label: 'Ventas' }] }),
  action({ key: 'orders.ship', app: 'orders', label: 'Marcar pedido como enviado', reversible: false }),
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Put = { url: string; body: VantiosSettingsDto };
let puts: Put[];
let putReply: (body: VantiosSettingsDto) => Response | Promise<Response>;
let usage: VantiosUsageDto;
let modelsReply: () => Response;
let settings: VantiosSettingsDto;

beforeEach(() => {
  puts = [];
  usage = USAGE;
  settings = SETTINGS;
  modelsReply = () => json(MODELS);
  putReply = (body) => json(body);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/setup/vantios/settings' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as VantiosSettingsDto;
        puts.push({ url, body });
        return putReply(body);
      }
      if (url === '/api/setup/vantios/settings') return json(settings);
      if (url === '/api/setup/vantios/models') return modelsReply();
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url === '/api/setup/vantios/usage') return json(usage);
      if (url === '/api/setup/permission-sets') return json(SETS);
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
        <VantiosSettingsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByLabelText('Nombre visible del asistente');
}

const nameInput = () => screen.getByLabelText('Nombre visible del asistente') as HTMLInputElement;
const bar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });

describe('Setup > VantiOS', () => {
  it('shows the sticky save bar only while there are unsaved changes, and Descartar restores the values', async () => {
    await renderPage();
    expect(bar()).toBeNull();

    fireEvent.change(nameInput(), { target: { value: 'Asistente Bravik' } });
    const region = bar();
    expect(region).not.toBeNull();
    expect(within(region as HTMLElement).getByRole('button', { name: 'Guardar' })).toBeTruthy();

    fireEvent.click(within(region as HTMLElement).getByRole('button', { name: 'Descartar' }));
    expect(nameInput().value).toBe('VantiOS');
    expect(bar()).toBeNull();

    // typing the stored value back is not a change either
    fireEvent.change(nameInput(), { target: { value: 'otro' } });
    fireEvent.change(nameInput(), { target: { value: 'VantiOS' } });
    expect(bar()).toBeNull();
    expect(puts).toHaveLength(0);
  });

  it('saves, shows the saving state, a success toast, and hides the bar', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    putReply = async (body) => {
      await gate;
      return json(body);
    };
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Asistente Bravik' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    const saving = await screen.findByRole('button', { name: 'Guardando…' });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Descartar' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await screen.findByText('Configuración de VantiOS guardada');
    expect(bar()).toBeNull();
    expect(puts).toHaveLength(1);
    expect(puts[0].body.displayName).toBe('Asistente Bravik');
    expect(nameInput().value).toBe('Asistente Bravik');
  });

  it('shows a 422 field error under the right field, keeps the values and the bar', async () => {
    putReply = () =>
      json(
        {
          statusCode: 422,
          code: 'VALIDATION_ERROR',
          message: 'Revisá los datos ingresados.',
          errors: [
            { pointer: '/displayName', detail: 'El nombre del asistente debe tener entre 1 y 60 caracteres.' },
            { pointer: '/suggestedQuestions/1/text', detail: 'Cada pregunta debe tener entre 1 y 120 caracteres.' },
          ],
        },
        422,
      );
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Nombre rechazado' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    const nameError = await screen.findByText('El nombre del asistente debe tener entre 1 y 60 caracteres.');
    expect(nameInput().getAttribute('aria-invalid')).toBe('true');
    expect(nameInput().getAttribute('aria-describedby')).toContain(nameError.id);

    const second = screen.getByLabelText('Pregunta sugerida 1 de Sellium');
    const questionError = screen.getByText('Cada pregunta debe tener entre 1 y 120 caracteres.');
    expect(second.getAttribute('aria-describedby')).toBe(questionError.id);
    // the first question has no error
    expect(screen.getByLabelText('Pregunta sugerida 1 de Arconte').getAttribute('aria-invalid')).toBe('false');

    expect(await screen.findByText('Revisá los campos marcados. Tus cambios siguen acá.')).toBeTruthy();
    expect(nameInput().value).toBe('Nombre rechazado');
    expect(bar()).not.toBeNull();

    // editing the field clears its error
    fireEvent.change(nameInput(), { target: { value: 'Nombre nuevo' } });
    expect(screen.queryByText('El nombre del asistente debe tener entre 1 y 60 caracteres.')).toBeNull();
  });

  it('keeps the values and offers to retry when saving fails without field errors', async () => {
    putReply = () => json({ message: 'Error interno' }, 500);
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Otro nombre' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('No se pudo guardar. Tus cambios siguen acá.');
    expect(nameInput().value).toBe('Otro nombre');
    expect(bar()).not.toBeNull();
    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('stores the budget in whole cents from an es-AR amount, and refuses text that is not an amount', async () => {
    await renderPage();
    const budget = screen.getByLabelText('Presupuesto mensual (USD)') as HTMLInputElement;
    expect(budget.value).toBe('150,00');

    fireEvent.change(budget, { target: { value: '1.234,5' } });
    fireEvent.blur(budget);
    expect(budget.value).toBe('1.234,50');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(puts[0].body.monthlyBudgetCents).toBe(123450);
    expect(Number.isInteger(puts[0].body.monthlyBudgetCents)).toBe(true);

    fireEvent.change(budget, { target: { value: '12,345' } });
    fireEvent.blur(budget);
    const error = screen.getByText('Ingresá un monto válido, por ejemplo 150,00.');
    expect(budget.getAttribute('aria-describedby')).toContain(error.id);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(puts).toHaveLength(1));
  });

  it('asks for confirmation before turning VantiOS off, and applies it only on save', async () => {
    await renderPage();
    const sw = screen.getByRole('switch', { name: 'VantiOS habilitado' });
    expect(sw.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(sw);
    const dialog = await screen.findByRole('dialog', { name: '¿Desactivar VantiOS?' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(bar()).toBeNull();

    fireEvent.click(sw);
    const again = await screen.findByRole('dialog', { name: '¿Desactivar VantiOS?' });
    fireEvent.click(within(again).getByRole('button', { name: 'Desactivar VantiOS' }));
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    expect(screen.getByText(/VantiOS está desactivado/)).toBeTruthy();
    expect(puts).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(puts[0].body.enabled).toBe(false);

    // turning it back on needs no confirmation
    fireEvent.click(sw);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });

  it('shows the usage meter, top people and split by source, with the warning banner past the threshold', async () => {
    usage = { ...USAGE, monthToDateCents: 12750, percent: 85, overWarning: true };
    await renderPage();
    await screen.findByText('Lucía Fernández');
    expect(screen.getByText('US$ 127,50 de US$ 150,00')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Consumo del mes' }).getAttribute('aria-valuenow')).toBe('85');
    expect(screen.getByText('US$ 12,60')).toBeTruthy();
    expect(screen.getByText('Chat web')).toBeTruthy();
    expect(screen.getByText('Prueba de borrador')).toBeTruthy();
    expect(screen.getByText(/Tu equipo usó el 85 % del tope mensual/)).toBeTruthy();
  });

  describe('Modelos: catálogo de OpenRouter', () => {
    it('shows name, id and the price per 1M of every catalogue model in a searchable list', async () => {
      await renderPage();
      const search = (await screen.findByLabelText('Modelo estándar')) as HTMLInputElement;
      expect(search.type).toBe('search');
      expect(screen.getByTestId('standardModel-chosen').textContent).toContain('OpenAI: GPT-6 Luna');
      expect(screen.getByTestId('standardModel-chosen').textContent).toContain('openai/gpt-6-luna');
      // The three tiers each list the whole catalogue: name, id, prices as the server formats them.
      expect(screen.getAllByText('Vendor: Free')).toHaveLength(3);
      expect(screen.getAllByText('vendor/free-model')).toHaveLength(3);
      expect(screen.getAllByText('Entrada US$ 1,25 · Salida US$ 10,00 por 1M de tokens').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Entrada US$ 0,00 · Salida US$ 0,00 por 1M de tokens').length).toBeGreaterThan(0);
      expect(screen.queryByText(/lista básica/)).toBeNull();
    });

    it('filters by every word of the name or the id and picks a model, which is what gets saved', async () => {
      await renderPage();
      const search = (await screen.findByLabelText('Modelo profundo')) as HTMLInputElement;
      fireEvent.change(search, { target: { value: 'FREE vendor' } });
      // Only the deep tier's list is narrowed: one match there, the full catalogue in the others.
      const sizes = screen
        .getAllByRole('list', { name: 'Modelos disponibles' })
        .map((l) => within(l).queryAllByRole('button').length);
      expect(sizes.sort()).toEqual([1, 3, 3]);
      fireEvent.change(search, { target: { value: 'no-existe-este-modelo' } });
      expect(screen.getByText('Ningún modelo coincide con la búsqueda.')).toBeTruthy();
      fireEvent.change(search, { target: { value: 'free' } });
      const deepList = screen
        .getAllByRole('list', { name: 'Modelos disponibles' })
        .find((l) => within(l).queryAllByRole('button').length === 1) as HTMLElement;
      fireEvent.click(within(deepList).getByRole('button', { name: /Vendor: Free/ }));
      expect(bar()).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect(puts[0].body.deepModel).toBe('vendor/free-model');
      expect(puts[0].body.standardModel).toBe('openai/gpt-6-luna');
    });

    it('shows a model that left the catalogue as chosen but not listed', async () => {
      settings = { ...SETTINGS, lightModel: 'vendor/retirado' };
      await renderPage();
      await screen.findByLabelText('Modelo ligero');
      expect(screen.getByTestId('lightModel-chosen').textContent).toContain('vendor/retirado');
      expect(screen.getByText('Este modelo no está en el catálogo actual.')).toBeTruthy();
    });

    it('says so when the list is the built-in one (OpenRouter did not answer)', async () => {
      modelsReply = () => json({ ...MODELS, source: 'fallback' });
      await renderPage();
      expect(await screen.findByText(/lista básica con precios de referencia/)).toBeTruthy();
    });

    it('falls back to typing the id when the catalogue cannot be loaded, and the server error shows under the field', async () => {
      modelsReply = () => json({ message: 'boom' }, 500);
      putReply = () =>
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
      await renderPage();
      const input = (await screen.findByLabelText('Modelo estándar')) as HTMLInputElement;
      expect(input.type).toBe('text');
      expect(screen.getAllByText(/No se pudo cargar el catálogo de modelos/)).toHaveLength(3);
      fireEvent.change(input, { target: { value: 'x/y' } });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      const error = await screen.findByText(/«x\/y» no está en el catálogo de OpenRouter/);
      expect(input.getAttribute('aria-describedby')).toContain(error.id);
      expect(bar()).not.toBeNull();
    });
  });

  describe('Tope mensual por persona', () => {
    const capInput = () => screen.getByLabelText('Tope mensual por persona (opcional)') as HTMLInputElement;

    it('is empty (no cap) by default and goes out as null when it stays empty', async () => {
      await renderPage();
      expect(capInput().value).toBe('');
      expect(capInput().placeholder).toBe('Sin tope');
      fireEvent.change(nameInput(), { target: { value: 'Otro' } });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect(puts[0].body.userMonthlyCapCents).toBeNull();
    });

    it('always sends the cap field: an empty input goes out as null (no cap), never omitted', async () => {
      await renderPage();
      fireEvent.change(nameInput(), { target: { value: 'Otro' } });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect('userMonthlyCapCents' in puts[0].body).toBe(true);
      expect(puts[0].body.userMonthlyCapCents).toBeNull();
    });

    it('stores an es-AR amount as whole cents, shows the stored one, and empty clears it', async () => {
      await renderPage();
      fireEvent.change(capInput(), { target: { value: '1.234,5' } });
      fireEvent.blur(capInput());
      expect(capInput().value).toBe('1.234,50');
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect(puts[0].body.userMonthlyCapCents).toBe(123450);
      expect(Number.isInteger(puts[0].body.userMonthlyCapCents)).toBe(true);
      expect(capInput().value).toBe('1.234,50');
      expect(bar()).toBeNull();

      fireEvent.change(capInput(), { target: { value: '' } });
      expect(bar()).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() => expect(puts).toHaveLength(2));
      expect(puts[1].body.userMonthlyCapCents).toBeNull();
      await waitFor(() => expect(bar()).toBeNull());
    });

    it('loads the stored cap as an amount and treats the null of the server as no cap', async () => {
      settings = { ...SETTINGS, userMonthlyCapCents: 2500 };
      await renderPage();
      expect(capInput().value).toBe('25,00');
      cleanup();
      settings = { ...SETTINGS, userMonthlyCapCents: null as unknown as undefined };
      await renderPage();
      expect(capInput().value).toBe('');
      expect(bar()).toBeNull();
    });

    it('refuses text that is not an amount and never sends it', async () => {
      await renderPage();
      fireEvent.change(capInput(), { target: { value: '12,345' } });
      fireEvent.blur(capInput());
      const error = screen.getByText(/Ingresá un monto válido, por ejemplo 25,00/);
      expect(capInput().getAttribute('aria-describedby')).toContain(error.id);
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() => expect(puts).toHaveLength(0));
      expect(bar()).not.toBeNull();
    });
  });

  it('lists every person with their usage and their status against the cap', async () => {
    const person = (n: number, name: string, costCents: number, capPercent: number, capReached: boolean) => ({
      userId: `u${n}`,
      name,
      tokens: 1000 * n,
      costMicroUsd: costCents * 10_000,
      costCents,
      capCents: 1000,
      capPercent,
      capReached,
    });
    usage = {
      ...USAGE,
      userCapCents: 1000,
      users: [
        person(1, 'Lucía Fernández', 1260, 126, true),
        person(2, 'Martín Acosta', 910, 91, false),
        person(3, 'Paula Sosa', 100, 10, false),
        person(4, 'Raúl Díaz', 50, 5, false),
        person(5, 'Sol Vera', 20, 2, false),
        person(6, 'Tomás Gil', 10, 1, false),
      ],
    };
    await renderPage();
    const table = await screen.findByRole('table', { name: 'Consumo del mes por persona' });
    expect(within(table).getAllByRole('row')).toHaveLength(7); // header + six people, not only five
    const lucia = within(table).getByRole('rowheader', { name: 'Lucía Fernández' }).closest('tr') as HTMLElement;
    expect(within(lucia).getByText('US$ 12,60')).toBeTruthy();
    expect(within(lucia).getByText('Tope alcanzado (US$ 10,00)')).toBeTruthy();
    const martin = within(table).getByRole('rowheader', { name: 'Martín Acosta' }).closest('tr') as HTMLElement;
    expect(within(martin).getByText('91 % de US$ 10,00')).toBeTruthy();
    expect(screen.getByText('Tope por persona: US$ 10,00 al mes.')).toBeTruthy();
  });

  it('shows "Sin tope" for each person when the client has no cap per person', async () => {
    await renderPage();
    const table = await screen.findByRole('table', { name: 'Consumo del mes por persona' });
    expect(within(table).getAllByText('Sin tope')).toHaveLength(2);
    expect(screen.getByText(/No hay tope por persona/)).toBeTruthy();
  });

  it('lists the 4 VantiOS grants read-only with who grants them and links to the permission sets', async () => {
    await renderPage();
    const table = await screen.findByRole('table', { name: 'Permisos del chat de VantiOS' });
    for (const grant of [
      'tool.vantios:execute',
      'tool.vantios-attachments:execute',
      'tool.vantios-voice:execute',
      'tool.vantios-usage:execute',
    ]) {
      expect(within(table).getByText(grant)).toBeTruthy();
    }
    const useRow = within(table).getByText('tool.vantios:execute').closest('tr') as HTMLElement;
    await within(useRow).findByText('Ventas');
    expect(within(useRow).getByText('Administrador')).toBeTruthy();
    expect(within(table).queryAllByRole('checkbox')).toHaveLength(0);
    const link = screen.getByRole('link', { name: 'Editar en Conjuntos de permisos' });
    expect(link.getAttribute('href')).toBe('/setup/administracion/permission-sets');
  });

  it('shows Conocimiento as not available yet, with the upload disabled', async () => {
    await renderPage();
    expect(screen.getByText('Disponible en la próxima fase.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Subir documento' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a notice instead of the form without setup:manage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'forbidden', code: 'FORBIDDEN' }, 403)));
    render(
      <QueryTestWrapper>
        <ToastProvider>
          <VantiosSettingsPage />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect((await screen.findByRole('alert')).textContent).toContain('No tenés permiso para configurar VantiOS');
    expect(screen.queryByLabelText('Nombre visible del asistente')).toBeNull();
  });

  describe('Herramientas y permisos: acciones', () => {
    it('lists the actions by app as read-only info: grant, screen permission and the sets that can use each one', async () => {
      await renderPage();
      const table = await screen.findByRole('table', { name: 'Acciones de escritura de VantiOS' });
      expect(within(table).getByRole('rowheader', { name: 'Arconte' })).toBeTruthy();
      expect(within(table).getByRole('rowheader', { name: 'Pedidos de Sellium' })).toBeTruthy();
      expect(within(table).getByText('Descripción de Confirmar pedido')).toBeTruthy();
      expect(within(table).getByText('tool.vantios-orders-confirm:execute')).toBeTruthy();
      expect(within(table).getByText('Quién la puede usar')).toBeTruthy();
      expect(within(table).getAllByText('Irreversible')).toHaveLength(2);
      expect(within(table).getAllByText('Reversible')).toHaveLength(2);
      const approveSets = within(table).getByRole('list', { name: 'Conjuntos que pueden Aprobar documento' });
      expect(within(approveSets).getByText('Administrador')).toBeTruthy();
      expect(within(table).getAllByText('Ningún conjunto de permisos la tiene todavía').length).toBeGreaterThan(0);
    });

    it('has no switch to enable an action: access is assigned in Conjuntos de permisos', async () => {
      await renderPage();
      await screen.findByRole('table', { name: 'Acciones de escritura de VantiOS' });
      expect(screen.queryByRole('switch', { name: /^Habilitar (?!VantiOS)/ })).toBeNull();
      const link = screen.getByRole('link', { name: 'Asignar en Conjuntos de permisos' });
      expect(link.getAttribute('href')).toBe('/setup/administracion/permission-sets');
      expect(bar()).toBeNull();
    });

    it('does not send enabledActions when saving the settings', async () => {
      await renderPage();
      await screen.findByRole('table', { name: 'Acciones de escritura de VantiOS' });
      fireEvent.click(screen.getByRole('switch', { name: 'VantiOS habilitado' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Desactivar VantiOS' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect(puts).toHaveLength(1);
      expect('enabledActions' in puts[0].body).toBe(false);
    });
  });
});
