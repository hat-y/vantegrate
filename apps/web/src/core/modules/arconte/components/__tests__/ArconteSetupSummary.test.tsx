// @vitest-environment jsdom
// Setup → Resumen de Arconte and the boxes beside each settings page: figures of the API, each box
// with its own loading, refusal and failure, and nothing the API does not return.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { ArconteSummaryPage } from '../../setup/ArconteSummaryPage';
import { AlertasAside, CanalesAside, LecturaAside } from '../../setup/boxes';
import { SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import type { ArconteInsights } from '../../lib/contract';

const slice = (key: string, total: number) => ({ key, total });

const INSIGHTS = {
  days: 30,
  granularity: 'day',
  received: 48,
  read: 43,
  untouched: 31,
  waiting: 5,
  failed: 2,
  withAlerts: 1,
  averageSeconds: '18.2',
  manualMinutes: 5,
  hoursSaved: '2.6',
  amountProcessed: '0',
  totals: [],
  series: [slice('2026-12-01', 2), slice('2026-12-02', 46)],
  topSuppliers: [],
  byStatus: [slice('approved', 30), slice('exported', 11), slice('review', 5), slice('error', 2), slice('processing', 0)],
  bySource: [slice('upload', 0), slice('email', 31), slice('whatsapp', 17)],
} as unknown as ArconteInsights;

const STORED = { ...SETTINGS, features: { Alerts: true, EmailIntake: true, WhatsAppIntake: true } };

type Answer = () => Response;

function api({ insights, settings, documents }: { insights?: Answer; settings?: Answer; documents?: Answer } = {}) {
  return installFetch(
    me('setup:manage', 'arconte_documents:read'),
    (c) => (c.url.pathname === '/api/arconte/insights' ? (insights ?? (() => json(INSIGHTS)))() : undefined),
    (c) => (c.url.pathname === '/api/arconte/settings' ? (settings ?? (() => json(STORED)))() : undefined),
    (c) =>
      c.url.pathname === '/api/arconte/documents'
        ? (documents ?? (() => json(listOf([]))))()
        : undefined,
  );
}

const region = (name: string) => screen.findByRole('region', { name });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Resumen de Arconte', () => {
  it('shows the figures of the last 30 days, where the documents are and the settings', async () => {
    const fetch = api();
    renderWithProviders(<ArconteSummaryPage />);

    const panel = await region('Arconte');
    expect(panel.textContent).toContain('48Documentos recibidos');
    expect(panel.textContent).toContain('72 %');
    expect(panel.textContent).toContain('31 de 43 leídos');
    expect(panel.textContent).toContain('5Esperan a una persona');
    expect(panel.textContent).toContain('18,2 s');
    expect(within(panel).getByRole('table', { name: 'Documentos por día' })).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Ver estadísticas' }).getAttribute('href')).toBe(
      '/arconte/estadisticas',
    );
    expect(fetch.last('GET', '/api/arconte/insights')?.url.searchParams.get('days')).toBe('30');

    expect((await region('Cómo llegaron')).textContent).toContain('Correo31');
    const statuses = await region('En qué están');
    expect(statuses.textContent).toContain('Aprobados41');
    expect(statuses.textContent).toContain('Con error2');
    expect(statuses.textContent).not.toContain('Procesando');

    const list = await region('Ajustes de Arconte');
    expect((await within(list).findByRole('link', { name: /Canales y exportación/ })).textContent).toContain(
      'Correo y WhatsApp',
    );
    expect(within(list).getByRole('link', { name: /Lectura y aprobación/ }).textContent).toContain('Confianza 85 %');
    expect(within(list).getByRole('link', { name: /Alertas/ }).textContent).toContain('Encendidas');
    // Choosing models needs its own grant.
    expect(within(list).queryByRole('link', { name: /Modelo de IA/ })).toBeNull();
  });

  it('leaves out what the person may not read', async () => {
    api({ insights: () => json({ message: 'Sin permiso.' }, 403) });
    renderWithProviders(<ArconteSummaryPage />);
    await region('Ajustes de Arconte');
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Cómo llegaron' })).toBeNull());
    expect(screen.queryByRole('region', { name: 'Arconte' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('offers to retry what failed, without showing a zero', async () => {
    let fail = true;
    api({ insights: () => (fail ? json({ message: 'x' }, 500) : json(INSIGHTS)) });
    renderWithProviders(<ArconteSummaryPage />);
    const message = await screen.findByText('No pudimos cargar los números de Arconte.');
    expect(screen.queryByText('Documentos recibidos')).toBeNull();
    fail = false;
    fireEvent.click(within(message.parentElement!).getByRole('button', { name: 'Reintentar' }));
    expect((await region('Arconte')).textContent).toContain('48');
  });
});

describe('Boxes beside the Arconte settings', () => {
  it('shows what arrived by channel and the last documents', async () => {
    api({
      documents: () =>
        json(listOf([makeDoc({ source: 'email' }), makeDoc({ id: 'doc-2', documentNumber: undefined, pointOfSale: undefined })])),
    });
    renderWithProviders(<CanalesAside />);
    const arrived = await region('Llegaron en los últimos 30 días');
    await within(arrived).findByText('Subida manual');
    expect(arrived.textContent).toContain('Subida manual0');
    const latest = await region('Lo último que entró');
    expect(await within(latest).findByText('Factura A 0004-00012345')).toBeTruthy();
    expect(within(latest).getByText('ARC-000147')).toBeTruthy();
  });

  it('splits the approved documents into untouched and with a person', async () => {
    api();
    renderWithProviders(<LecturaAside />);
    const box = await region('Últimos 30 días');
    expect(await within(box).findByText('Aprobados sin tocar')).toBeTruthy();
    expect(box.textContent).toContain('Aprobados sin tocar31');
    expect(box.textContent).toContain('Aprobados con una persona10');
    expect(box.textContent).toContain('Esperan a una persona5');
  });

  it('asks only for the documents with alerts', async () => {
    const fetch = api({
      documents: () => json(listOf([makeDoc({ alerts: [{ code: 'X', level: 'warn', label: 'Vence pronto', message: 'm' }] as never })])),
    });
    renderWithProviders(<AlertasAside />);
    expect(await screen.findByText('Vence pronto')).toBeTruthy();
    expect(fetch.last('GET', '/api/arconte/documents')?.url.searchParams.get('alertsOnly')).toBe('true');
  });
});
