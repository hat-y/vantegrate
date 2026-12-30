// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { LabAgentsPage } from '../LabAgentsPage';
import { LabSettingsPage } from '../LabSettingsPage';
import { ALL, at, button, ENTER, input, open, RUN, SETTINGS } from './harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const has = (name: string) => screen.queryByRole('button', { name }) !== null;
const tabs = () => screen.getAllByRole('tab').map((t) => t.textContent);
const caseRow = { id: 'c1', fileName: 'a.pdf', supplierName: 'Norte', group: 'improve', copies: 1, origin: 'upload' };
const routes = {
  'GET /cases': () => ({ body: { cases: [caseRow], improveInvoices: 1, reservedInvoices: 0 } }),
  'GET /cases/reviews/a': () => ({
    body: {
      summary: { id: 'a', fileName: 'a.pdf', state: 'to-review', noReading: 'failed' },
      contentType: 'application/pdf',
      fields: [],
      lines: [],
    },
  }),
  'GET /tests/t1': () => ({
    body: {
      summary: {
        id: 't1', status: 'running', usedModel: 'a', triedModel: 'b', models: [{ model: 'b' }],
        readingsDone: 1, readingsTotal: 6, costMicroUsd: 0, unknownCosts: 0, maxCostCents: 500,
      },
      results: [],
      cases: [],
    },
  }),
};
const WITHOUT_RUN: [string, string[]][] = [
  ['only entering', [ENTER]],
  ['settings without running', [ENTER, SETTINGS]],
  ['running without entering', [RUN]],
];
const WITH_RUN: [string, string[]][] = [
  ['running', [ENTER, RUN]],
  ['all', ALL],
];

beforeEach(() => at(''));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › permisos (S47)', () => {
  it.each(WITHOUT_RUN)('%s: nothing that calls a model is offered; cases by hand stay', async (_, grants) => {
    const { posts } = open(routes, grants);
    expect(await screen.findByRole('table', { name: 'Casos' })).toBeTruthy();
    expect(tabs()).toEqual(['Instrucciones', 'Casos', 'Pruebas']);
    expect(screen.queryByRole('button', { name: 'Leer' })).toBeNull();
    expect(screen.queryByLabelText('Subir facturas')).toBeNull();
    expect(has('Nuevo caso')).toBe(true);
    expect(has('Desde Arconte')).toBe(true);
    (await screen.findByRole('checkbox', { name: 'Elegir Norte' })).click();
    expect(await button('Cambiar grupo')).toBeTruthy();
    expect(has('Probar estos')).toBe(false);
    expect(posts()).toEqual([]);
  });

  it.each(WITH_RUN)('%s: everything that calls a model is offered', async (_, grants) => {
    at('&vista=casos');
    open(routes, grants);
    expect(await screen.findByLabelText('Subir facturas')).toBeTruthy();
    expect(tabs()).toEqual(['Probar', 'Instrucciones', 'Casos', 'Pruebas']);
    (await screen.findByRole('checkbox', { name: 'Elegir Norte' })).click();
    expect(await button('Probar estos')).toBeTruthy();
  });

  it.each([
    ['&vista=pruebas', 'Nueva prueba', 'Todavía no hay pruebas'],
    ['&vista=pruebas&prueba=t1', 'Frenar', '1 de 6 lecturas'],
    ['&vista=casos&revisar=a', 'Leer de nuevo', 'Guardar y seguir'],
  ])('%s: «%s» only with the grant to run', async (query, action, stays) => {
    at(query);
    open(routes, [ENTER]);
    expect(await screen.findByText(stays)).toBeTruthy();
    expect(has(action)).toBe(false);
    cleanup();
    at(query);
    open(routes, [ENTER, RUN]);
    expect(await button(action)).toBeTruthy();
  });

  it('by hand, a case is not read with a model without the grant', async () => {
    at('&vista=casos&caso=nuevo');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:doc', revokeObjectURL: () => undefined }));
    open(routes, [ENTER]);
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(await input('Elegir documento'), {
      target: { files: [new File(['%PDF-'], 'f.pdf', { type: 'application/pdf' })] },
    });
    expect(await button('Guardar caso')).toBeTruthy();
    expect(has('Leer con el modelo de hoy')).toBe(false);
  });

  it('says it when the permissions cannot be loaded, and offers nothing', async () => {
    open({ ...routes, 'GET /api/auth/me': () => ({ status: 500, body: {} }) });
    expect(await screen.findByText('No se pudieron cargar tus permisos.')).toBeTruthy();
    expect(screen.queryByLabelText('Subir facturas')).toBeNull();
  });

  it.each([
    ['without the grant', [ENTER, RUN], false],
    ['with it', [ENTER, SETTINGS], true],
  ])('Ajustes %s', async (_, grants, can) => {
    open({}, grants as string[], <ToastProvider><LabSettingsPage /></ToastProvider>);
    const cap = await input('Tope del mes (US$)');
    expect(cap.value).toBe('40,00');
    for (const label of ['Tope del mes (US$)', 'Avisar al llegar a (%)', 'Máximo por prueba (US$)', 'Clave de OpenRouter']) {
      expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(!can);
    }
    expect(screen.queryByText('Solo lectura: no tenés permiso para cambiar estos ajustes.') === null).toBe(can);
    expect(screen.queryByRole('link', { name: 'Cargar una clave en Credenciales externas' }) !== null).toBe(can);
  });

  it.each([
    ['Probar', ALL, 'Probar Lectura de facturas'],
    ['Casos', [ENTER], 'Ver casos de Lectura de facturas'],
  ])('the list of agents says «%s»', async (text, grants, name) => {
    open({}, grants, <LabAgentsPage />);
    const table = await screen.findByRole('table', { name: 'Agentes' });
    expect((await within(table).findByRole('link', { name })).textContent).toBe(text);
  });
});
