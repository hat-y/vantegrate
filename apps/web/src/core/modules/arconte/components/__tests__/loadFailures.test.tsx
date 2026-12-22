// @vitest-environment jsdom
// A failed load is never an empty screen or a zero; a failed refresh keeps what was on screen.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InboxPage from '../InboxPage';
import InsightsPage from '../InsightsPage';
import ReviewPage from '../ReviewPage';
import { SETTINGS, installFetch, json, makeDoc, problem, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

beforeEach(() => resetNav());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settings = (c: { url: URL }) =>
  c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined;
const down = () => problem(500, 'connection refused 10.0.0.4:5432', 'INTERNAL_ERROR');

describe('Mesa de entrada without data', () => {
  it('shows the failure with Reintentar and no zero counters', async () => {
    installFetch(settings, (c) => (c.url.pathname === '/api/arconte/documents' ? down() : undefined));
    renderWithProviders(<InboxPage />);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(alert.textContent).not.toContain('10.0.0.4');
    expect(screen.getByRole('button', { name: /^Todos\s*—$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Exportar aprobados \(—\)/ })).toBeTruthy();
  });
});

describe('permissions that could not be read', () => {
  it('the review does not claim the person has no access', async () => {
    installFetch(
      settings,
      (c) => (c.url.pathname === '/api/auth/me' ? down() : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents/doc-1' ? json(makeDoc()) : undefined),
    );
    renderWithProviders(<ReviewPage id="doc-1" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudieron cargar tus permisos');
    expect(within(alert).getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(screen.queryByText('Sin acceso')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aprobar' })).toBeNull();
  });
});

describe('Estadísticas after a failed refresh', () => {
  it('keeps the figures and says the refresh failed', async () => {
    let fail = false;
    const insights = {
      days: 30, received: 3, read: 3, failed: 0, untouched: 1, waiting: 1, withAlerts: 0,
      averageSeconds: 2, hoursSaved: 1, manualMinutes: 5, amountProcessed: '0', totals: [],
      granularity: 'day', series: [{ key: '2026-06-01', total: 3 }], byStatus: [], bySource: [], topSuppliers: [],
    };
    installFetch(settings, (c) =>
      c.url.pathname === '/api/arconte/insights' ? (fail ? down() : json(insights)) : undefined,
    );
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByTestId('kpi-received').textContent).toBe('3');
  });
});
