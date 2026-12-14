// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  VantiosLimitAction,
  type PermissionSet,
  type VantiosActionDto,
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
  standardModel: 'google/gemini-2.5-flash',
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
  enabledActions: [],
};

const USAGE: VantiosUsageDto = {
  monthToDateMicroUsd: 41_200_000,
  monthToDateCents: 4120,
  budgetCents: 15000,
  percent: 27,
  warnAtPercent: 80,
  overWarning: false,
  topUsers: [
    { userId: 'u1', name: 'Lucía Fernández', tokens: 1_840_000, costMicroUsd: 12_600_000, costCents: 1260 },
    { userId: 'u2', name: 'Martín Acosta', tokens: 1_310_000, costMicroUsd: 9_100_000, costCents: 910 },
  ],
  bySource: [
    { source: 'chat_web', tokens: 1, costMicroUsd: 1, costCents: 1850 },
    { source: 'playground', tokens: 1, costMicroUsd: 1, costCents: 480 },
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
    requiredCapability: 'orders:edit',
    reversible: true,
    riskNote: 'Nota de riesgo.',
    enabled: false,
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

beforeEach(() => {
  puts = [];
  usage = USAGE;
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
      if (url === '/api/setup/vantios/settings') return json(SETTINGS);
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
    const actionSwitch = (label: string) => screen.getByRole('switch', { name: `Habilitar ${label}` });

    it('lists the actions by app, all off, with the reversible pill and the sets that can use each one', async () => {
      await renderPage();
      const table = await screen.findByRole('table', { name: 'Acciones de escritura de VantiOS' });
      expect(within(table).getByRole('rowheader', { name: 'Arconte' })).toBeTruthy();
      expect(within(table).getByRole('rowheader', { name: 'Pedidos de Sellium' })).toBeTruthy();
      expect(within(table).getByText('Descripción de Confirmar pedido')).toBeTruthy();
      for (const a of ACTIONS) expect(actionSwitch(a.label).getAttribute('aria-checked')).toBe('false');
      expect(within(table).getAllByText('Irreversible')).toHaveLength(2);
      expect(within(table).getAllByText('Reversible')).toHaveLength(2);
      const approveSets = within(table).getByRole('list', { name: 'Conjuntos que pueden Aprobar documento' });
      expect(within(approveSets).getByText('Administrador')).toBeTruthy();
      expect(within(table).getAllByText('Ningún conjunto todavía').length).toBeGreaterThan(0);
      expect(bar()).toBeNull();
    });

    it('turning on a reversible action marks the form dirty without asking, and off again clears it', async () => {
      await renderPage();
      const sw = await screen.findByRole('switch', { name: 'Habilitar Confirmar pedido' });
      fireEvent.click(sw);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(sw.getAttribute('aria-checked')).toBe('true');
      expect(bar()).not.toBeNull();
      fireEvent.click(sw);
      expect(sw.getAttribute('aria-checked')).toBe('false');
      expect(bar()).toBeNull();
      expect(puts).toHaveLength(0);
    });

    it('asks for confirmation before enabling an irreversible action; cancelling leaves it off and clean', async () => {
      await renderPage();
      const sw = await screen.findByRole('switch', { name: 'Habilitar Marcar pedido como enviado' });
      fireEvent.click(sw);
      const dialog = await screen.findByRole('dialog', { name: '¿Habilitar «Marcar pedido como enviado»?' });
      expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(sw.getAttribute('aria-checked')).toBe('false');
      expect(bar()).toBeNull();

      fireEvent.click(sw);
      const again = await screen.findByRole('dialog', { name: '¿Habilitar «Marcar pedido como enviado»?' });
      fireEvent.click(within(again).getByRole('button', { name: 'Habilitar acción' }));
      await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
      expect(bar()).not.toBeNull();
      expect(puts).toHaveLength(0);

      // turning an irreversible one off needs no confirmation
      fireEvent.click(sw);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(sw.getAttribute('aria-checked')).toBe('false');
    });

    it('saves the enabled actions in catalogue order through the save bar', async () => {
      await renderPage();
      const ship = await screen.findByRole('switch', { name: 'Habilitar Marcar pedido como enviado' });
      fireEvent.click(screen.getByRole('switch', { name: 'Habilitar Confirmar pedido' }));
      fireEvent.click(ship);
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Habilitar acción' }),
      );
      await waitFor(() => expect(ship.getAttribute('aria-checked')).toBe('true'));
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Configuración de VantiOS guardada');
      expect(puts).toHaveLength(1);
      expect(puts[0].body.enabledActions).toEqual(['orders.confirm', 'orders.ship']);
      expect(bar()).toBeNull();
    });

    it('shows the field error the server gives for an action key and keeps the switches', async () => {
      putReply = () =>
        json(
          {
            code: 'VALIDATION_ERROR',
            message: 'Revisá los datos ingresados.',
            errors: [{ pointer: '/enabledActions/0', detail: '«orders.confirm» no es una acción de VantiOS.' }],
          },
          400,
        );
      await renderPage();
      const sw = await screen.findByRole('switch', { name: 'Habilitar Confirmar pedido' });
      fireEvent.click(sw);
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await screen.findByText('Revisá los campos marcados. Tus cambios siguen acá.');
      expect(sw.getAttribute('aria-checked')).toBe('true');
      expect(bar()).not.toBeNull();
    });
  });
});
