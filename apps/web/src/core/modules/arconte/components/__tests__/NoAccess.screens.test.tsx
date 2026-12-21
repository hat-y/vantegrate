// @vitest-environment jsdom
// S2: where a screen would show a field the person cannot read, it says «Sin acceso» (the backend
// sends the field empty, which must not look like a missing value). Only fetch is faked.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import ConversationDocumentCard from '../ConversationDocumentCard';
import InboxPage from '../InboxPage';
import InsightsPage from '../InsightsPage';
import type { ArconteInsights } from '../../lib/contract';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const read = (...keys: string[]) => keys.map((k) => `arconte_documents.${k}:read`);
const noAccess = (el: HTMLElement) => within(el).getByText('Sin acceso');

beforeEach(() => resetNav());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ConversationDocumentCard', () => {
  async function card(...grants: string[]) {
    installFetch(me(...grants));
    renderWithProviders(<ConversationDocumentCard doc={makeDoc()} />);
    // Permissions arrive after the first paint: wait for the person's grants to apply.
    await screen.findByTestId('arconte-card');
  }
  const dd = (label: string) => screen.getByText(label).nextElementSibling as HTMLElement;

  it('says «Sin acceso» for the supplier and the total the person cannot read', async () => {
    await card('arconte_documents:read');
    await waitFor(() => expect(noAccess(dd('Proveedor'))).toBeTruthy());
    expect(noAccess(dd('Total'))).toBeTruthy();
    expect(screen.queryByText('Distribuidora Pampa Norte S.R.L.')).toBeNull();
  });

  it('shows each field it can read and «Sin acceso» only on the other', async () => {
    await card('arconte_documents:read', ...read('supplierName'));
    await waitFor(() => expect(noAccess(dd('Total'))).toBeTruthy());
    expect(dd('Proveedor').textContent).toBe('Distribuidora Pampa Norte S.R.L.');
  });

  it('keeps showing the values to an administrator with its explicit grants', async () => {
    await card(...ADMIN_GRANTS);
    await waitFor(() => expect(dd('Proveedor').textContent).toBe('Distribuidora Pampa Norte S.R.L.'));
    expect(dd('Total').textContent).toContain('1.210,00');
    expect(screen.queryByText('Sin acceso')).toBeNull();
  });
});

describe('DocumentsTable columns (Mesa de entrada)', () => {
  async function open(...grants: string[]) {
    installFetch(
      me(...grants),
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf([makeDoc()])) : undefined),
    );
    renderWithProviders(<InboxPage />);
    return screen.findByTestId('arconte-row-ARC-000147');
  }

  it('says «Sin acceso» in the supplier, number, date and total cells the person cannot read', async () => {
    const row = await open('arconte_documents:read');
    await waitFor(() => expect(within(row).getAllByText('Sin acceso').length).toBeGreaterThanOrEqual(4));
    expect(within(row).queryByText('Distribuidora Pampa Norte S.R.L.')).toBeNull();
    expect(within(row).queryByText('00012345', { exact: false })).toBeNull();
    expect(within(row).queryByText('02/06/2026')).toBeNull();
    // What is not a document field keeps showing: the code and the status.
    expect(within(row).getByText('ARC-000147')).toBeTruthy();
  });

  it('shows the cells it can read and «Sin acceso» only on the rest', async () => {
    const row = await open('arconte_documents:read', ...read('supplierName', 'supplierTaxId', 'issueDate'));
    await waitFor(() => expect(within(row).getByText('Distribuidora Pampa Norte S.R.L.')).toBeTruthy());
    expect(within(row).getByText('02/06/2026')).toBeTruthy();
    expect(within(row).getByText('30-25179338-3')).toBeTruthy();
    expect(within(row).getAllByText('Sin acceso')).toHaveLength(2); // number and total
  });

  it('shows everything to an administrator with its explicit grants', async () => {
    const row = await open(...ADMIN_GRANTS);
    await waitFor(() => expect(within(row).getByText('Distribuidora Pampa Norte S.R.L.')).toBeTruthy());
    expect(within(row).queryByText('Sin acceso')).toBeNull();
  });
});

describe('Estadísticas', () => {
  const insights = (): ArconteInsights => ({
    days: 30,
    granularity: 'day',
    received: 10,
    read: 8,
    untouched: 4,
    waiting: 1,
    failed: 1,
    withAlerts: 0,
    manualMinutes: 5,
    hoursSaved: '0.3',
    amountProcessed: '0',
    totals: [],
    series: ['2026-06-01', '2026-06-02', '2026-06-03'].map((key) => ({ key, total: 3 })),
    topSuppliers: [],
    byStatus: [{ key: 'approved', total: 10 }],
    bySource: [{ key: 'upload', total: 10 }],
  });
  async function open(...grants: string[]) {
    installFetch(me(...grants), (c) => (c.url.pathname === '/api/arconte/insights' ? json(insights()) : undefined));
    renderWithProviders(<InsightsPage />);
    await screen.findByTestId('kpi-received');
  }

  it('says «Sin acceso» for the amount and the supplier ranking without totalAmount/currency/supplierName', async () => {
    await open('arconte_documents:read');
    await waitFor(() => expect(noAccess(screen.getByTestId('kpi-amount'))).toBeTruthy());
    expect(noAccess(screen.getByRole('region', { name: /Proveedores con mayor monto/ }))).toBeTruthy();
    expect(screen.getByTestId('kpi-received').textContent).toBe('10');
  });

  it('keeps the amount when totalAmount and currency are readable, and the ranking needs the supplier too', async () => {
    await open('arconte_documents:read', ...read('totalAmount', 'currency'));
    await waitFor(() => expect(noAccess(screen.getByRole('region', { name: /Proveedores con mayor monto/ }))).toBeTruthy());
    expect(within(screen.getByTestId('kpi-amount')).queryByText('Sin acceso')).toBeNull();
  });

  it('shows no «Sin acceso» to an administrator with its explicit grants', async () => {
    await open(...ADMIN_GRANTS);
    expect(screen.queryByText('Sin acceso')).toBeNull();
    expect(screen.getByText('Todavía no hay documentos aprobados con proveedor y total.')).toBeTruthy();
  });
});
