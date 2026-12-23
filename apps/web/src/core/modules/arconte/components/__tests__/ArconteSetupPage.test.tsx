// @vitest-environment jsdom
// Setup → Arconte, seen from the outside: the stored values load into the form, an edit saves only
// the members of its page, the API's field errors appear under the fields, and a person without
// tool.arconte-settings:execute (setup:manage alone is not enough) sees a read-only page.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import ArconteSetupPage, { ARCONTE_SETUP_VIEWS, type ArconteSetupView } from '../ArconteSetupPage';
import { ARCONTE_SETUP_SECTION } from '@/core/setup/arconteSection';
import { SETTINGS, installFetch, json, me, renderWithProviders } from './kit';
import type { ArconteSettings } from '../../lib/contract';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const STORED: ArconteSettings = {
  ...SETTINGS,
  features: { AutoApprove: true, Reread: true, Alerts: true, FiscalCode: true, Ask: true, WhatsAppIntake: false, WhatsAppReply: false, EmailIntake: false },
  readingModels: ['google/gemini-3.1-flash-lite', 'openai/gpt-4.1-mini'],
  controlModel: 'openai/gpt-4.1-mini',
  confidenceThreshold: 85,
  timeoutSec: 120,
  manualMinutes: 5,
};

function itemOf(view: ArconteSetupView) {
  const item = ARCONTE_SETUP_SECTION.items!.find((i) => i.ID === view)!;
  return item;
}

function open(view: ArconteSetupView, canManage = true) {
  return renderWithProviders(
    <ArconteSetupPage view={view} section={ARCONTE_SETUP_SECTION} item={itemOf(view)} canManage={canManage} />,
  );
}

function api(put?: (body: unknown) => Response, ...grants: string[]) {
  return installFetch(
    me(...(grants.length ? grants : ['setup:manage', 'tool.arconte-settings:execute'])),
    (c) => (c.url.pathname === '/api/arconte/settings' && c.method === 'GET' ? json(STORED) : undefined),
    (c) => (c.url.pathname === '/api/arconte/settings' && c.method === 'PUT' && put ? put(c.body) : undefined),
  );
}

const validation = (errors: { pointer: string; detail: string }[]) =>
  new Response(
    JSON.stringify({ statusCode: 400, code: 'VALIDATION_ERROR', message: 'Datos inválidos', errors }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Setup de Arconte', () => {
  it('loads the stored values and the defaults into the reading page', async () => {
    api();
    open('lectura');
    expect(screen.queryByLabelText('Modelos de lectura')).toBeNull();
    expect(screen.queryByLabelText('Modelo de control (relectura)')).toBeNull();
    expect((await screen.findByLabelText('Confianza mínima') as HTMLInputElement).value).toBe('85');
    expect((screen.getByLabelText('Espera máxima por lectura') as HTMLInputElement).value).toBe('120');
    expect(screen.getByRole('switch', { name: 'Releer lo que no cierra' }).getAttribute('aria-checked')).toBe('true');
    // Not stored: the API's default for the feature is what shows (here, off).
    expect(screen.getByRole('switch', { name: 'Detectar duplicados' }).getAttribute('aria-checked')).toBe('false');
    // Same save bar as every Setup page: it only exists while there are changes.
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).toBeNull();
  });

  it('saves only what changed in its own page and confirms with a toast', async () => {
    const fetch = api(() => json({ ...STORED, timeoutSec: 90, features: { ...STORED.features, Reread: false } }));
    open('lectura');
    const timeout = (await screen.findByLabelText('Espera máxima por lectura')) as HTMLInputElement;
    fireEvent.change(timeout, { target: { value: '90' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Releer lo que no cierra' }));
    expect(screen.getByRole('region', { name: 'Cambios sin guardar' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await screen.findByText('Configuración guardada');
    expect(fetch.last('PUT', '/api/arconte/settings')?.body).toEqual({
      timeoutSec: 90,
      features: { Reread: false },
    });
    expect(timeout.value).toBe('90');
    expect(screen.getByRole('switch', { name: 'Releer lo que no cierra' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).toBeNull();
  });

  it('shows the API messages under the fields they point at and saves nothing', async () => {
    api(() =>
      validation([
        { pointer: '/timeoutSec', detail: 'Tiempo máximo de espera (s) debe ser un número entero entre 10 y 600.' },
      ]),
    );
    open('lectura');
    const timeout = (await screen.findByLabelText('Espera máxima por lectura')) as HTMLInputElement;
    fireEvent.change(timeout, { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    const message = await screen.findByText('Tiempo máximo de espera (s) debe ser un número entero entre 10 y 600.');
    expect(timeout.getAttribute('aria-invalid')).toBe('true');
    expect(message.getAttribute('role')).toBe('alert');
    expect(screen.queryByText('Configuración guardada')).toBeNull();
    // The typed value stays so it can be fixed.
    expect(timeout.value).toBe('5000');
    expect((screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('lists a message that points at nothing on this page instead of losing it', async () => {
    api(() => validation([{ pointer: '/features/Nope', detail: 'No existe la función «Nope».' }]));
    open('alertas');
    fireEvent.click(await screen.findByRole('switch', { name: 'Avisar cuando algo no es normal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No existe la función «Nope».')).toBeTruthy();
  });

  it('edits the alerts, the screens and the channels with their own members', async () => {
    const fetch = api((body) => json({ ...STORED, ...(body as object) }));
    const alerts = open('alertas');
    fireEvent.change(await screen.findByLabelText('Aumento de un precio'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración guardada');
    expect(fetch.last('PUT', '/api/arconte/settings')?.body).toEqual({ pricePercent: 12 });
    alerts.unmount();

    const exports = open('canales');
    fireEvent.change(await screen.findByLabelText('Estadísticas al abrir'), { target: { value: '365' } });
    fireEvent.change(screen.getByLabelText('Formato para exportar'), { target: { value: 'tsv' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(fetch.last('PUT', '/api/arconte/settings')?.body).toEqual({ defaultDays: 365, defaultExportFormat: 'tsv' }),
    );
    exports.unmount();

    open('canales');
    const wa = await screen.findByRole('switch', { name: 'Tomar los archivos que llegan' });
    expect(wa.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(wa);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(fetch.last('PUT', '/api/arconte/settings')?.body).toEqual({ features: { WhatsAppIntake: true } }),
    );
    expect(screen.getByText('Siempre activo')).toBeTruthy();
  });

  it('is read-only when the route does not let the person manage: values visible, nothing editable, no Guardar', async () => {
    const fetch = api();
    open('lectura', false);
    const banner = await screen.findByRole('note');
    expect(banner.textContent).toContain('Solo lectura');
    expect(banner.textContent).not.toContain('setup:manage');
    expect(((await screen.findByLabelText('Confianza mínima')) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: 'Releer lo que no cierra' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(fetch.count('PUT', '/api/arconte/settings')).toBe(0);
  });

  it('is read-only with setup:manage alone: the switches need their own grant', async () => {
    const fetch = api(undefined, 'setup:manage', 'arconte_documents:read');
    open('lectura');
    const banner = await screen.findByRole('note');
    expect(banner.textContent).toContain('Solo lectura');
    expect(((await screen.findByLabelText('Confianza mínima')) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: 'Releer lo que no cierra' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(fetch.count('PUT', '/api/arconte/settings')).toBe(0);
  });

  it('turns read-only when the API refuses the save with 403', async () => {
    api(() => json({ message: 'Falta el permiso tool.arconte-settings:execute.', code: 'FORBIDDEN' }, 403));
    open('lectura');
    fireEvent.click(await screen.findByRole('switch', { name: 'Comparar con el código del documento' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect((await screen.findByRole('note')).textContent).toContain('Solo lectura');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it('Descartar puts the stored values back and sends nothing', async () => {
    const fetch = api();
    open('lectura');
    const timeout = (await screen.findByLabelText('Espera máxima por lectura')) as HTMLInputElement;
    fireEvent.change(timeout, { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(timeout.value).toBe('120');
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).toBeNull();
    expect(fetch.count('PUT', '/api/arconte/settings')).toBe(0);
  });

  it('shows the load error and retries', async () => {
    let fail = true;
    installFetch((c) =>
      c.url.pathname === '/api/arconte/settings' ? (fail ? json({ message: 'No disponible.' }, 500) : json(STORED)) : undefined,
    );
    open('canales');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Ocurrió un error en el servidor. Intentá de nuevo.');
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByLabelText('Cargar un documento a mano lleva')).toBeTruthy();
  });

  it('does not offer the reserved «Preguntas» switch: it has no effect, so it is not a Setup page', () => {
    expect(ARCONTE_SETUP_VIEWS).not.toContain('preguntas');
    expect(ARCONTE_SETUP_SECTION.items?.map((i) => i.ID)).not.toContain('preguntas');
  });

  it('sends only the fiscal formats when only they changed, next to the reading controls', async () => {
    const fetch = api((body) => json({ ...STORED, ...(body as object) }));
    open('lectura');
    fireEvent.click(await screen.findByRole('checkbox', { name: /Argentina/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración guardada');
    expect(fetch.last('PUT', '/api/arconte/settings')?.body).toEqual({ fiscalFormats: [] });
  });

  it('holds a link back while there are changes, and lets it through once they are discarded', async () => {
    const fetch = api();
    open('alertas');
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/setup/arconte/canales';
    link.addEventListener('click', (ev) => ev.preventDefault());

    fireEvent.click(await screen.findByRole('switch', { name: 'Avisar cuando algo no es normal' }));
    fireEvent.click(link);
    const dialog = await screen.findByRole('dialog', { name: '¿Salir sin guardar?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(link);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Salir sin guardar' }));
    expect(push).toHaveBeenCalledWith('/setup/arconte/canales');

    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch.count('PUT', '/api/arconte/settings')).toBe(0);
    link.remove();
  });

  it('says why «Formatos que se cruzan» is disabled while the code cross-check is off, and enables it when turned on', async () => {
    installFetch((c) =>
      c.url.pathname === '/api/arconte/settings' && c.method === 'GET'
        ? json({ ...STORED, features: { ...STORED.features, FiscalCode: false } })
        : undefined,
    );
    open('lectura');
    const ar = (await screen.findByRole('checkbox', { name: /Argentina/ })) as HTMLInputElement;
    expect(ar.matches(':disabled')).toBe(true);
    const reason = screen.getByText(
      'Está deshabilitado porque «Comparar con el código del documento» está apagado. Activalo arriba para elegir el país.',
    );
    expect(ar.closest('fieldset')?.contains(reason)).toBe(true);
    expect(ar.closest('fieldset')?.getAttribute('aria-describedby')).toBe(reason.id);

    fireEvent.click(screen.getByRole('switch', { name: 'Comparar con el código del documento' }));
    expect(ar.matches(':disabled')).toBe(false);
    expect(screen.queryByText(/Está deshabilitado porque/)).toBeNull();
  });

  it('does not show the FiscalCode reason when the cross-check is on', async () => {
    api();
    open('lectura');
    const ar = (await screen.findByRole('checkbox', { name: /Argentina/ })) as HTMLInputElement;
    expect(ar.matches(':disabled')).toBe(false);
    expect(screen.queryByText(/Está deshabilitado porque/)).toBeNull();
  });
});
