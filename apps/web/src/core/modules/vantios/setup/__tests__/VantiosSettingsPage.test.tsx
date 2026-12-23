// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { VantiosSettingsPage } from '../VantiosSettingsPage';
import { SETTINGS, json, stubVantiosApi, type Api } from './fixtures';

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
        <VantiosSettingsPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByLabelText('Nombre del asistente');
}

const nameInput = () => screen.getByLabelText('Nombre del asistente') as HTMLInputElement;
const bar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });

describe('Setup > VantiOS > General', () => {
  it('shows the sticky save bar only while there are unsaved changes, and Descartar restores the values', async () => {
    await renderPage();
    expect(bar()).toBeNull();

    fireEvent.change(nameInput(), { target: { value: 'Asistente Bravik' } });
    const region = bar();
    expect(region).not.toBeNull();
    expect(within(region as HTMLElement).getByRole('button', { name: 'Guardar cambios' })).toBeTruthy();

    fireEvent.click(within(region as HTMLElement).getByRole('button', { name: 'Descartar' }));
    expect(nameInput().value).toBe('VantiOS');
    expect(bar()).toBeNull();

    // typing the stored value back is not a change either
    fireEvent.change(nameInput(), { target: { value: 'otro' } });
    fireEvent.change(nameInput(), { target: { value: 'VantiOS' } });
    expect(bar()).toBeNull();
    expect(api.puts).toHaveLength(0);
  });

  it('saves, shows the saving state, a success toast, and hides the bar', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    api.putReply = async (body) => {
      await gate;
      return json(body);
    };
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Asistente Bravik' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    const saving = await screen.findByRole('button', { name: 'Guardando…' });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Descartar' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await screen.findByText('Configuración de VantiOS guardada');
    expect(bar()).toBeNull();
    expect(api.puts).toHaveLength(1);
    expect(api.puts[0].displayName).toBe('Asistente Bravik');
    expect(nameInput().value).toBe('Asistente Bravik');
  });

  it('shows a 422 field error under the right field, keeps the values and the bar', async () => {
    api.putReply = () =>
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
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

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
    api.putReply = () => json({ message: 'Error interno' }, 500);
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Otro nombre' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('No se pudo guardar. Tus cambios siguen acá.');
    expect(nameInput().value).toBe('Otro nombre');
    expect(bar()).not.toBeNull();
    expect((screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks for confirmation before turning VantiOS off, and applies it only on save', async () => {
    await renderPage();
    const sw = screen.getByRole('switch', { name: 'VantiOS encendido' });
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
    expect(api.puts).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(api.puts[0].enabled).toBe(false);

    // turning it back on needs no confirmation
    fireEvent.click(sw);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });

  it('has the enable switch, the suggested questions, privacy and retention and Conocimiento, and nothing of the other pages', async () => {
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'VantiOS en general' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'VantiOS encendido' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Preguntas sugeridas de Arconte' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Privacidad' })).toBeTruthy();
    expect(screen.getByLabelText('Guardar conversaciones')).toBeTruthy();
    expect(screen.getByText('Disponible en la próxima fase.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Subir documento' }) as HTMLButtonElement).disabled).toBe(true);
    // Models, budget and usage live in their own pages.
    expect(screen.queryByLabelText('Presupuesto mensual del cliente (USD)')).toBeNull();
    expect(screen.queryByLabelText('Modelo estándar')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows no permissions, no actions table and no link or text about grants (S19)', async () => {
    await renderPage();
    expect(screen.queryByText(/Herramientas y permisos/)).toBeNull();
    expect(screen.queryByText(/Acciones que pueden cambiar datos/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/tool\.vantios/)).toBeNull();
    expect(screen.queryByText(/Conjuntos de permisos/)).toBeNull();
    expect(screen.queryAllByRole('link').filter((l) => /permission-sets/.test(l.getAttribute('href') ?? ''))).toHaveLength(0);
    // ...and it does not even ask the API for them.
    expect(api.urls.filter((u) => /actions|permission-sets/.test(u))).toEqual([]);
  });

  it('saves the stored per-person cap untouched: the PUT always carries it', async () => {
    api.settings = { ...SETTINGS, userMonthlyCapCents: 2500 };
    await renderPage();
    fireEvent.change(nameInput(), { target: { value: 'Otro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Configuración de VantiOS guardada');
    expect(api.puts[0].userMonthlyCapCents).toBe(2500);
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
    expect(screen.queryByLabelText('Nombre del asistente')).toBeNull();
  });

  it('previews the name and the suggested questions as they are being edited', async () => {
    await renderPage();
    const preview = () => screen.getByRole('region', { name: 'Así lo ve tu equipo' });
    expect(within(preview()).getByText('¿Qué documentos tienen alertas hoy?')).toBeTruthy();
    fireEvent.change(nameInput(), { target: { value: 'Asistente Bravik' } });
    expect(within(preview()).getByText('Asistente Bravik')).toBeTruthy();
  });
});
