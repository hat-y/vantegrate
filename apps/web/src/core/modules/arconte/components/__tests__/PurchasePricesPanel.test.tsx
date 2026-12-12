// @vitest-environment jsdom

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import PurchasePricesPanel from '../PurchasePricesPanel';
import { installFetch, json, problem, renderWithProviders } from './kit';

const LINES = {
  days: 30,
  lines: [
    {
      documentId: 'd1',
      code: 'ARC-000010',
      supplierName: 'Molino Sur',
      supplierTaxId: '30-1',
      issueDate: '2026-12-01',
      currency: 'ARS',
      description: 'Harina 000',
      quantity: '10',
      unit: 'kg',
      unitPrice: '1500.50',
      amount: '15005.00',
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Precios de compra', () => {
  it('lists the priced lines of the period', async () => {
    installFetch((c) =>
      c.url.pathname === '/api/arconte/purchase-prices' ? json(LINES) : undefined,
    );
    renderWithProviders(<PurchasePricesPanel days={30} />);
    expect(await screen.findByText('Harina 000')).toBeTruthy();
    expect(screen.getByText('Molino Sur')).toBeTruthy();
    expect(screen.getByText('ARC-000010')).toBeTruthy();
    expect(screen.getByText('$ 1.500,50')).toBeTruthy();
  });

  it('says the period has no prices', async () => {
    installFetch((c) =>
      c.url.pathname === '/api/arconte/purchase-prices' ? json({ days: 30, lines: [] }) : undefined,
    );
    renderWithProviders(<PurchasePricesPanel days={30} />);
    expect(await screen.findByTestId('prices-empty')).toBeTruthy();
    expect(screen.getByText('Todavía no hay precios de compra en este período.')).toBeTruthy();
  });

  it('shows the request error and retries', async () => {
    let fail = true;
    installFetch((c) => {
      if (c.url.pathname !== '/api/arconte/purchase-prices') return undefined;
      return fail ? problem(500, 'No se pudieron leer los precios.', 'INTERNAL') : json(LINES);
    });
    renderWithProviders(<PurchasePricesPanel days={30} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No se pudieron leer los precios.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Harina 000')).toBeTruthy();
  });
});
